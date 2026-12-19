"""Permutation-invariant training for contested speech, disjoint from all field tests.

The optimizer sees pairs of isolated mono snippets from the previous training
partition only. No reference transcripts, microphone arrays, commercial
outputs, synthetic text deletions or published evaluation answers enter it.
"""
from pathlib import Path
from collections import defaultdict
import argparse,math,sys,time
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from field19 import load,save,digest,fingerprint
from isolate19 import Separate,CONFIG
from voiceset19 import TAGS

SEED=192708


class Corpus:
    def __init__(self,work,verify=True):
        root=work/'voiceset'
        cfg=load(root/'manifest.json')
        if verify:
            assert digest(root/'train.pcm')==cfg['pcm']
        self.audio=np.memmap(root/'train.pcm',dtype='<i2',mode='r')
        assert len(self.audio)==sum(i['samples'] for i in cfg['rows'])
        assert cfg['source']==fingerprint(cfg['rows'])
        self.inputs={k:cfg[k] for k in ('counts','speakers','source','pcm','registry')}
        self.banks=defaultdict(list)
        self.registry=defaultdict(set)
        talkers=defaultdict(set)
        for sample in cfg['rows']:
            self.banks[sample['phase'],sample['tag']].append(sample)
            talkers[sample['phase']].add(sample['speaker'])
            self.registry[sample['phase']].add(sample['key'])
        self.registry={k:sorted(v)for k,v in self.registry.items()}
        assert not talkers['train']&talkers['validation']
        assert not set(self.registry['train'])&set(self.registry['validation'])

    def take(self,record,rng,length,partial):
        size=record['samples']
        n=min(length,size)
        if partial and rng.random()<.24:
            n=min(n,max(19000,round(rng.uniform(.59,.98)*length)))
        a=rng.integers(record['start'],record['start']+size-n+1)
        delay=0 if n==length else rng.integers(length-n+1)
        x=self.audio[a:a+n].astype('f')
        x-=x.mean()
        power=np.sqrt(np.mean(x*x))
        if not np.isfinite(power) or power<12. or np.max(abs(x))<45.:
            return
        if partial and rng.random()<.46:
            # Sparse reflections in addition to the real room impulse response.
            for t in rng.integers(210,2400,size=3):
                x[t:]+=rng.uniform(-.24,.28)*x[:-t]
        if partial and rng.random()<.12:
            x[1:]-=rng.uniform(.25,.76)*x[:-1]
        if partial and rng.random()<.10:
            x[1:]+=rng.uniform(.35,.80)*x[:-1]
        x*=1./max(1.,np.sqrt(np.mean(x*x)))
        fade=min(n//2,160)
        taper=np.linspace(0.,1.,fade,dtype='f')
        x[:fade]*=taper
        x[-fade:]*=taper[::-1]
        out=np.zeros(length,'f')
        out[delay:delay+n]=x
        return out

    def draw(self,rng,phase,length,count,fixed=None):
        pairs=[]
        train=phase=='train'
        for j in range(count):
            tag=fixed or (TAGS[0] if rng.random()<.55 else TAGS[1] if rng.random()<.87 else TAGS[2])
            other=tag if fixed or rng.random()<.84 else TAGS[rng.integers(len(TAGS))]
            src=[]
            for name in (tag,other):
                choices=self.banks[phase,name]
                for attempt in range(50):
                    row=choices[rng.integers(len(choices))]
                    if src and row['speaker']==src[0][0]:
                        continue
                    y=self.take(row,rng,length,train)
                    if y is not None:
                        src.append((row['speaker'],y))
                        break
                else:
                    raise ValueError('Insufficient distinct voices')
            a,b=(q[1]for q in src)
            level=rng.uniform(-7.,7.) if train else rng.uniform(-6.,6.)
            a*=10**(level/40.)
            b*=10**(-level/40.)
            pairs.append((a,b))
        return torch.from_numpy(np.asarray(pairs,dtype='f')).cuda(non_blocking=True)


def objective(est,truth):
    """Optimal source ordering, averaged over both sources in decibels."""
    a=est.float()-est.float().mean(-1,keepdim=True)
    b=truth.float()-truth.float().mean(-1,keepdim=True)
    prod=torch.bmm(a,b.transpose(1,2))/b.shape[-1]
    va=a.square().mean(-1)[:,:,None]
    vb=b.square().mean(-1)[:,None,:]
    signal=prod.square()/(vb+1.e-7)
    scale=10.*torch.log10((signal+1.e-6)/((va-signal).clamp_min(0.)+1.e-5))
    direct=10.*torch.log10((vb+1.e-6)/((va+vb-2.*prod).clamp_min(0.)+1.e-5))
    def order(z):
        return torch.stack(((z[:,0,0]+z[:,1,1])*.5,(z[:,0,1]+z[:,1,0])*.5),-1)
    si=order(scale)
    score=si*.38+order(direct)*.62
    best=score.argmax(-1,keepdim=True)
    return -score.gather(-1,best).mean(),si.gather(-1,best)[:,0]


def frozen(net):
    return {k:t.detach().cpu().half().contiguous()for k,t in net.state_dict().items()}


@torch.no_grad()
def evaluate(net,corpus,step=8,per=72):
    net.eval()
    rng=np.random.default_rng(SEED+1)
    brief={}
    for name in TAGS:
        records=[]
        for j in range(0,per,step):
            pairs=corpus.draw(rng,'validation',48000,min(step,per-j),name)
            x=pairs.sum(1)
            y=net(x)
            residual=(y.sum(1)-x).abs().max()
            assert residual<.0002 and torch.isfinite(y).all()
            raw=objective(x[:,None].expand_as(y),pairs)[1]
            separated=objective(y,pairs)[1]
            records.extend((separated-raw).cpu().tolist())
        values=np.asarray(records)
        brief[name]=dict(n=len(records),mean=round(float(values.mean()),5),
                    median=round(float(np.median(values)),5),q10=round(float(np.quantile(values,.1)),5),
                    better=int((values>0.).sum()))
    return brief


def run(args):
    torch.manual_seed(SEED)
    torch.cuda.manual_seed_all(SEED)
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=False
    torch.backends.cudnn.benchmark=False
    root=args.output
    root.mkdir(exist_ok=True)
    state=root/'resume.pt'
    print('prepare',root.name,args.steps,args.batch,args.frames,flush=True)
    corpus=Corpus(args.work)
    save(root/'registry.json',corpus.registry)
    net=Separate(**CONFIG).cuda()
    check=Separate(**CONFIG).cuda()
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,betas=(.9,.98),weight_decay=.012)
    sched=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=args.lr,total_steps=args.steps,pct_start=.08,
                    div_factor=8.,final_div_factor=40.,cycle_momentum=False)
    amp=not args.float
    scaler=torch.amp.GradScaler('cuda',enabled=amp,init_scale=256.)
    n=sum(v.numel()for v in net.parameters())
    assert n<=98000
    print('params',n,'device',torch.cuda.get_device_name(),flush=True)
    best=-100.
    first=0
    log=[]
    t0=time.monotonic()
    weight=root/'filter.safetensors'
    args0=dict(batch=args.batch,steps=args.steps,frames=args.frames,lr=args.lr,amp=amp,
               initial=digest(args.init) if args.init else None,period=args.period,seed=SEED)
    if args.init:
        net.load_state_dict(load_file(str(args.init)),strict=True)
    if state.exists():
        obj=torch.load(state,map_location='cpu',weights_only=True)
        assert obj['training']==args0 and obj['inputs']==corpus.inputs
        net.load_state_dict(obj['weights'])
        opt.load_state_dict(obj['opt'])
        sched.load_state_dict(obj['sched'])
        scaler.load_state_dict(obj['scale'])
        torch.cuda.set_rng_state(obj['gpu'])
        torch.set_rng_state(obj['rng'])
        best,first,log,chosen=obj['best'],obj['step'],obj['log'],obj['selected']
        assert weight.is_file()
        print('resume',first,chosen,best,flush=True)
    acc=torch.zeros(2,device='cuda')
    for i in range(first+1,args.steps+1):
        net.train()
        length=args.frames*160
        batch=corpus.draw(np.random.default_rng(SEED+2+i),'train',length,args.batch)
        opt.zero_grad(set_to_none=True)
        with torch.autocast('cuda',dtype=torch.float16,enabled=amp):
            pred=net(batch.sum(1))
        loss,score=objective(pred,batch)
        scaler.scale(loss).backward()
        scaler.unscale_(opt)
        torch.nn.utils.clip_grad_norm_(net.parameters(),5.)
        scaler.step(opt)
        scaler.update()
        sched.step()
        acc[0]+=score.detach().mean()
        acc[1]+=1.
        if i%100==0 or i==args.steps:
            value=float(acc[0]/acc[1])
            assert math.isfinite(value)
            acc.zero_()
            print(i,'SI',round(value,3),'time',round(time.monotonic()-t0,1),'MiB',
                  round(torch.cuda.max_memory_allocated()/2**20),'scale',scaler.get_scale(),flush=True)
        if i%args.period and i!=args.steps and i!=200:
            continue
        blob=frozen(net)
        check.load_state_dict(blob,strict=True)
        validation=evaluate(check,corpus)
        metric=sum(validation[k]['mean']*w for k,w in zip(TAGS,(.6,.3,.1)))
        log.append(dict(step=i,held=validation,score=metric))
        if metric>best:
            best,chosen=metric,i
            save_file(blob,str(root/'prepared.safetensors'))
            (root/'prepared.safetensors').replace(weight)
        print('validation',i,[validation[k]['mean'] for k in TAGS],'selected',chosen,flush=True)
        save(root/'train.json',dict(kind='separate',history=log,selected=chosen,score=best,
             weights=digest(weight),parameters=n,training=args0,config=CONFIG,inputs=corpus.inputs,
             registry=digest(root/'registry.json'),seconds=round(time.monotonic()-t0,3)))
        torch.save(dict(step=i,inputs=corpus.inputs,training=args0,weights=net.state_dict(),opt=opt.state_dict(),
                  sched=sched.state_dict(),scale=scaler.state_dict(),rng=torch.get_rng_state(),
                  gpu=torch.cuda.get_rng_state(),best=best,selected=chosen,log=log),root/'next.pt')
        (root/'next.pt').replace(state)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--steps',type=int,default=24000)
    p.add_argument('--period',type=int,default=1200)
    p.add_argument('--frames',type=int,default=260)
    p.add_argument('--lr',type=float,default=.0021)
    p.add_argument('--batch',type=int,default=12)
    p.add_argument('--float',action='store_true')
    p.add_argument('--init',type=Path)
    run(p.parse_args())
