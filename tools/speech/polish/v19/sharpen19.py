"""Second stage. Preserve acoustic features and syllable posteriors through separation.

Only the mask network is updated. Keep a moving average to limit variation
between small mixture batches. Select on held-out training speakers.
"""
import argparse,math,time
from pathlib import Path
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from acousticloss19 import Frozen
from isolate19 import Separate,CONFIG
from isotrain19 import Corpus,TAGS,objective,frozen,evaluate
from field19 import save,load,digest

SEED=192850


@torch.no_grad()
def agreement(net,teacher,corpus,per=72):
    rng=np.random.default_rng(SEED+1)
    values={}
    for tag in TAGS:
        block=[]
        for j in range(0,per,8):
            z=corpus.draw(rng,'validation',48000,min(8,per-j),tag)
            signals=net(z.sum(1))
            loss,metrics=teacher.distance(signals,z)
            block.append(torch.cat((loss[None],metrics)))
        vals=torch.stack(block).mean(0).cpu().tolist()
        values[tag]=dict(zip(('loss','KL','features','syllableAgreement'),map(lambda x:round(x,6),vals)))
    return values


def run(args):
    assert __debug__ and torch.cuda.is_available()
    torch.manual_seed(SEED)
    torch.cuda.manual_seed_all(SEED)
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=False
    root=args.output
    root.mkdir(exist_ok=True)
    start=time.monotonic()
    teacher=Frozen(args.models,args.work/args.reader)
    corpus=Corpus(args.work)
    inputs=corpus.inputs
    save(root/'registry.json',corpus.registry)
    base=args.work/args.parent
    recorded=load(base/'train.json')
    source=base/'filter.safetensors'
    assert recorded['weights']==digest(source) and recorded['inputs']==inputs
    assert digest(root/'registry.json')==recorded['registry']
    init=load_file(str(source))
    net=Separate(**CONFIG).cuda().train()
    average=Separate(**CONFIG).cuda().eval().requires_grad_(False)
    held=Separate(**CONFIG).cuda().eval().requires_grad_(False)
    net.load_state_dict(init)
    average.load_state_dict(init)
    count=sum(v.numel() for v in net.parameters())
    assert count==recorded['parameters']
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,betas=(.9,.98),weight_decay=.01)
    sched=torch.optim.lr_scheduler.OneCycleLR(opt,total_steps=args.steps,max_lr=args.lr,pct_start=.09,
                                      div_factor=6.,final_div_factor=13.,cycle_momentum=False)
    log=[]
    best=-1e6
    chosen=None
    state=root/'resume.pt'
    weights=root/'filter.safetensors'
    cfg=dict(steps=args.steps,batch=args.batch,period=args.period,lr=args.lr,
             initial=digest(source),seed=SEED,strength=args.strength,teacher=teacher.key)
    print('source',cfg['initial'],count,'steps',args.steps,'teacher',teacher.key,flush=True)
    last=0
    if state.exists():
        saved=torch.load(state,map_location='cpu',weights_only=True)
        assert saved['config']==cfg and saved['inputs']==inputs
        net.load_state_dict(saved['network'])
        average.load_state_dict(saved['average'])
        opt.load_state_dict(saved['opt'])
        sched.load_state_dict(saved['sched'])
        torch.set_rng_state(saved['rng'])
        torch.cuda.set_rng_state(saved['gpu'])
        log=saved['log']
        last=saved['step']
        best=saved['best']
        chosen=saved['selected']
        assert weights.exists()
        print('resuming',last,chosen,flush=True)
    values=torch.zeros(5,device='cuda')
    for step in range(last+1 if log else 0,args.steps+1):
        if step:
            rng=np.random.default_rng(SEED+10000+step)
            seconds=(3,3,3,2,4,2)[step%6]
            truth=corpus.draw(rng,'train',seconds*16000,args.batch)
            opt.zero_grad(set_to_none=True)
            pred=net(truth.sum(1))
            direct,si=objective(pred,truth)
            perception,metrics=teacher.distance(pred,truth)
            loss=direct+args.strength*perception
            loss.backward()
            norm=torch.nn.utils.clip_grad_norm_(net.parameters(),5.,error_if_nonfinite=True)
            opt.step()
            sched.step()
            with torch.no_grad():
                update=max(.008,2./(step+1))
                torch._foreach_lerp_(list(average.parameters()),list(net.parameters()),update)
                values+=torch.stack((si.mean(),perception,metrics[-1],norm,loss))
            if step%100==0:
                stat=values.cpu().numpy()/100
                assert np.isfinite(stat).all()
                print(step,'SI,dist,agree,grad,loss',stat.round(4).tolist(),
                      'sec',round(time.monotonic()-start,2),'MiB',round(torch.cuda.max_memory_allocated()/2**20),flush=True)
                values.zero_()
        if step%args.period and step!=200 and step!=args.steps:
            continue
        blob=frozen(average)
        held.load_state_dict(blob)
        quality=evaluate(held,corpus)
        details=agreement(held,teacher,corpus)
        coeff=(.60,.30,.10)
        gain=sum(quality[n]['mean']*v for n,v in zip(TAGS,coeff))
        score=sum((quality[n]['mean']-1.2*details[n]['loss']+6*details[n]['syllableAgreement'])*v
                     for n,v in zip(TAGS,coeff))
        assert math.isfinite(score)
        log.append(dict(step=step,score=score,held=quality,perceptual=details,weightedSI=gain))
        if score>best:
            best=score
            chosen=step
            save_file(blob,str(root/'next.safetensors'))
            (root/'next.safetensors').replace(weights)
        print('validation',step,'selected',chosen,'score',round(score,4),
              [quality[n]['mean'] for n in TAGS],[details[n]['syllableAgreement'] for n in TAGS],flush=True)
        save(root/'train.json',dict(kind='separate',history=log,selected=chosen,score=best,
            weights=digest(weights),parameters=count,training=cfg,config=CONFIG,inputs=inputs,
            registry=digest(root/'registry.json'),seconds=round(time.monotonic()-start,3)))
        torch.save(dict(step=step,config=cfg,inputs=inputs,network=net.state_dict(),average=average.state_dict(),
                  opt=opt.state_dict(),sched=sched.state_dict(),log=log,best=best,selected=chosen,
                  rng=torch.get_rng_state(),gpu=torch.cuda.get_rng_state()),root/'tmp.pt')
        (root/'tmp.pt').replace(state)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','models','output'):
        p.add_argument(k,type=Path)
    p.add_argument('parent')
    p.add_argument('reader')
    p.add_argument('--steps',type=int,default=18000)
    p.add_argument('--lr',type=float,default=.00064)
    p.add_argument('--batch',type=int,default=9)
    p.add_argument('--strength',type=float,default=1.45)
    p.add_argument('--period',type=int,default=1200)
    run(p.parse_args())
