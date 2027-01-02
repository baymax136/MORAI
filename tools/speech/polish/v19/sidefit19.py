"""A third training stage for weak, short and partially overlapping turns.

Reuses only the speaker-disjoint PCM bank for the existing mask head.
Truth comes from independent live recordings mixed locally in memory.
No test recordings, transcripts, profiles or reference timestamps.
"""
from pathlib import Path
import argparse,time,math
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from acousticloss19 import Frozen
from isolate19 import Separate,CONFIG
from isotrain19 import Corpus,TAGS,objective,frozen
from field19 import load,save,digest

SEED=194733


def normalise(pair):
    rms=pair.square().mean(-1,keepdim=True).clamp_min(1e-6).sqrt()
    return pair/rms


def mixture(corpus,rng,phase,samples,count,source=None):
    """Vary which side is louder. Add fades only to the interrupted side."""
    pair=normalise(corpus.draw(rng,phase,samples,count,source))
    grid=torch.arange(samples,device=pair.device)[None,:]
    def column(values):
        return torch.as_tensor(values,device=pair.device,dtype=torch.float32)[:,None]
    duration=column(rng.uniform(.28,.86,count))*samples
    start=column(rng.uniform(0.,1.,count))*(samples-duration)
    fade=column(rng.uniform(160.,1100.,count))
    before=(grid-start)/fade
    after=(start+duration-grid)/fade
    mask=torch.minimum(before,after).clamp(0.,1.)
    # Long silent pauses must not create an all-zero source.
    partial=pair[:,1]*mask
    power=partial.square().mean(1,keepdim=True)
    use=(power>.055)&(column(rng.random(count))<.76)
    # Keep the short side quiet, but learn to protect the sustained
    # side as well. The reference order is only a training convention.
    level=10**(column(rng.uniform(-11.,-1.5,count))/20.)
    pair[:,1]=torch.where(use,partial,pair[:,1])*level
    return pair


def ordered(est,truth):
    with torch.no_grad():
        keep=(est*truth).mean((1,2))
        flip=(est.flip(1)*truth).mean((1,2))
    return torch.where((keep>=flip)[:,None,None],est,est.flip(1))


def spectral(est,truth,windows):
    aligned=ordered(est,truth)
    losses=[]
    def magnitudes(x,n,window):
        out=torch.stft(x.flatten(0,1),n,n//4,window=window,return_complex=True,
                       center=True,pad_mode='constant')
        return (out.abs().clamp_min(.0001)**.35).reshape(len(x),2,-1)
    for n,window in windows.items():
        wanted=magnitudes(truth,n,window)
        given=magnitudes(aligned,n,window)
        error=(wanted-given).abs().mean(-1)/(wanted.mean(-1)+.20)
        losses.append(error.mean())
    return torch.stack(losses).mean()


@torch.no_grad()
def check(net,teacher,corpus,batch,per=60):
    net.eval()
    table={}
    for weak in (False,True):
        rng=np.random.default_rng(SEED+int(weak))
        for tag in TAGS:
            records=[]
            for j in range(0,per,batch):
                n=min(batch,per-j)
                fn=mixture if weak else Corpus.draw
                truth=fn(corpus,rng,'validation',48000,n,tag)
                x=truth.sum(1)
                y=net(x)
                assert torch.isfinite(y).all() and (y.sum(1)-x).abs().max()<.0002
                d=objective(y,truth)[1]-objective(x[:,None].expand_as(y),truth)[1]
                aligned=ordered(y,truth)
                loss,m=teacher.distance(aligned,truth)
                def quality(index):
                    signal=truth[:,index].square().mean(-1)
                    error=(aligned[:,index]-truth[:,index]).square().mean(-1)
                    return (10.*torch.log10((signal+1e-6)/(error+1e-6))).mean()
                records.append(torch.stack([d.mean(),loss,m[-1],quality(0),quality(1)]))
            values=torch.stack(records).mean(0).cpu().tolist()
            name=('partial/' if weak else 'ordinary/')+tag
            table[name]=dict(n=per,**dict(zip(['siGain','loss','agreement','main','other'],values)))
    return table


def criteria(table):
    def total(prefix):
        result=0.
        for tag,v in zip(TAGS,(.6,.3,.1)):
            row=table[prefix+'/'+tag]
            result+=v*(.65*row['siGain']-1.25*row['loss']+6.5*row['agreement']+.15*row['main']+.20*row['other'])
        return result
    return total('ordinary'),total('partial')


def choose(quality,base):
    usual,soft=criteria(quality)
    a,b=criteria(base)
    return (.48*usual+.52*soft if usual>=a-.055 and soft>=b-.015 else -1.e4)


def run(args):
    torch.manual_seed(SEED)
    torch.cuda.manual_seed_all(SEED)
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=False
    torch.backends.cudnn.benchmark=False
    place=args.work/args.name
    place.mkdir(exist_ok=True)
    start=time.monotonic()
    parent=args.work/'iso50'
    meta=load(parent/'train.json')
    assert meta['weights']==digest(parent/'filter.safetensors')
    corpus=Corpus(args.work)
    save(place/'registry.json',corpus.registry)
    assert corpus.inputs==meta['inputs'] and digest(place/'registry.json')==meta['registry']
    teacher=Frozen(args.models,args.work/'dual17')
    assert teacher.key==meta['training']['teacher']
    cfg=dict(steps=args.steps,batch=args.batch,period=args.period,lr=args.lr,seed=SEED,
             teacher=teacher.key,initial=meta['weights'],trainer=digest(Path(__file__)))
    net=Separate(**CONFIG).cuda().train()
    avg=Separate(**CONFIG).cuda().eval().requires_grad_(False)
    held=Separate(**CONFIG).cuda().eval().requires_grad_(False)
    weights=load_file(str(parent/'filter.safetensors'))
    for model in (net,avg,held):
        model.load_state_dict(weights)
    assert sum(p.numel()for p in net.parameters())==meta['parameters']
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,betas=(.90,.98),weight_decay=.01)
    scheduler=torch.optim.lr_scheduler.OneCycleLR(opt,total_steps=args.steps,max_lr=args.lr,
           pct_start=.10,div_factor=8,final_div_factor=12.,cycle_momentum=False)
    state=place/'resume.pt'
    chosen,last,log,best=0,0,[],-math.inf
    elapsed=0.
    if state.exists():
        old=torch.load(state,map_location='cpu',weights_only=True)
        assert old['config']==cfg and old['inputs']==corpus.inputs
        net.load_state_dict(old['net'])
        avg.load_state_dict(old['avg'])
        opt.load_state_dict(old['opt'])
        scheduler.load_state_dict(old['schedule'])
        torch.set_rng_state(old['rng'])
        torch.cuda.set_rng_state(old['gpu'])
        chosen,last,log,best=old['chosen'],old['last'],old['log'],old['best']
        elapsed=old['elapsed']
    print(args.name,'from',last,'to',args.steps,'on',torch.cuda.get_device_name(),flush=True)
    windows={s:torch.hann_window(s,device='cuda')for s in (256,768)}
    totals=torch.zeros(4,device='cuda')
    weights_path=place/'filter.safetensors'
    for step in range(last+1 if log else 0,args.steps+1):
        if step:
            rng=np.random.default_rng(SEED+10000+step)
            samples=(48000,32000,48000,48000)[step%4]
            fn=mixture if rng.random()<.48 else Corpus.draw
            truth=fn(corpus,rng,'train',samples,args.batch)
            opt.zero_grad(set_to_none=True)
            pred=net(truth.sum(1))
            direct,si=objective(pred,truth)
            percept,metrics=teacher.distance(pred,truth)
            detail=spectral(pred,truth,windows)
            loss=direct+1.45*percept+1.8*detail
            loss.backward()
            norm=torch.nn.utils.clip_grad_norm_(net.parameters(),5.,error_if_nonfinite=True)
            opt.step()
            scheduler.step()
            with torch.no_grad():
                torch._foreach_lerp_(list(avg.parameters()),list(net.parameters()),max(.008,2./(step+1)))
                totals+=torch.stack((si.mean(),percept,detail,norm))
            if step%100==0:
                stat=totals.cpu().numpy()/100.
                assert np.isfinite(stat).all()
                print(step,stat.round(4).tolist(),round(elapsed+time.monotonic()-start,2),
                      round(torch.cuda.max_memory_allocated()/2**20),flush=True)
                totals.zero_()
        if step%args.period and step!=args.steps:
            continue
        blob=frozen(avg)
        held.load_state_dict(blob)
        quality=check(held,teacher,corpus,4)
        score=choose(quality,log[0]['held'] if log else quality)
        assert math.isfinite(score)
        log.append(dict(step=step,score=score,held=quality))
        if score>best:
            best=score
            chosen=step
            save_file(blob,str(place/'next.safetensors'))
            (place/'next.safetensors').replace(weights_path)
        print('validation',step,'selected',chosen,'score',round(score,5),
              'parts',[round(x,5)for x in criteria(quality)],flush=True)
        seconds=elapsed+time.monotonic()-start
        save(place/'train.json',dict(kind='separate',history=log,selected=chosen,score=best,
             weights=digest(weights_path),parameters=meta['parameters'],training=cfg,config=CONFIG,
             inputs=corpus.inputs,registry=digest(place/'registry.json'),seconds=round(seconds,3)))
        torch.save(dict(last=step,chosen=chosen,log=log,best=best,elapsed=seconds,
            config=cfg,inputs=corpus.inputs,net=net.state_dict(),avg=avg.state_dict(),
            opt=opt.state_dict(),schedule=scheduler.state_dict(),rng=torch.get_rng_state(),
            gpu=torch.cuda.get_rng_state()),place/'save.pt')
        (place/'save.pt').replace(state)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('models',type=Path)
    p.add_argument('name')
    p.add_argument('--steps',type=int,default=10800)
    p.add_argument('--batch',type=int,default=6)
    p.add_argument('--period',type=int,default=900)
    p.add_argument('--lr',type=float,default=.00025)
    assert __debug__ and torch.cuda.is_available()
    run(p.parse_args())
