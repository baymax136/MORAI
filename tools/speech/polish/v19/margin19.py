"""Training only. Contrast a transcript against local deletion and repetition rivals.

A second microphone is a separate training observation. Neither a competing
transcript nor a second microphone is required at inference time. Checkpoint
selection sees only held-out training speakers, texts and conversation dates.
"""
import argparse,math,random,time
from pathlib import Path
from collections import Counter
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from train_ctc19 import Reader,SEED,batches,datasets,codes
from score17 import align,omissions
from conference19 import groups
from field19 import digest,load,save


def load_sets(work,parent):
    training,valid,src,count,registry=groups(work,parent,work/'dual4')
    cfg=load(work/'dual5'/'train.json')
    assert registry==load(work/'dual5'/'registry.json') and cfg['initial']==src['weights']
    mic,check,_,levels,extra=datasets(work/'microphone',parent,['conference19'])
    assert levels==src['levels']
    assert all(set(v)<=set(registry[k]) for k,v in extra.items())
    for pool,key in ((mic,'train'),(check,'validation')):
        count[key+'/microphone']=len(pool)
    assert not set(registry['train'])&set(registry['validation'])
    valid['microphone']=check
    return [*training,mic],valid,cfg,count,registry


def rival(ref,obs,frames,rng):
    # Do not mine edits from the test ASR. Use the student's greedy acoustic
    # path only, with extra weight on very short, often unvoiced spans.
    size=len(ref)
    if size<3:
        return ref,0
    misses=[]
    if len(obs)<size+2 and rng.random()<.82:
        _,mapping,_=align(tuple(ref),tuple(obs))
        misses=[i for i,p in enumerate(mapping) if p==-1]*3+[i for i,p in enumerate(mapping) if p==-2]
    pos=rng.choice(misses) if misses else rng.randrange(size)
    width=min(size-1,rng.choice((1,2,2,2,3,3,4,5)))
    start=max(0,min(pos-rng.randrange(width),size-width))
    # Duplicated and competing spans prevent a blanket insertion bias.
    rate=rng.random()
    if rate<.28:
        diff=ref[:start]+ref[start:start+width]+ref[start:]
        if len(diff)+sum(a==b for a,b in zip(diff,diff[1:]))<=frames:
            return diff,width
    elif rate<.46 and obs:
        alt=obs[max(0,min(start,len(obs)-width)):][:width]
        diff=ref[:start]+alt+ref[start+width:]
        if diff!=ref and len(diff)+sum(a==b for a,b in zip(diff,diff[1:]))<=frames:
            return diff,width
    return ref[:start]+ref[start+width:],width


def objective(x,y,t,n,part,model,rng,penalty,margin):
    logits=model(x).log_softmax(-1)
    true=F.ctc_loss(logits.transpose(0,1),y,t,n,reduction='none')
    sizes=torch.tensor(n,device=x.device)
    primary=(true/sizes).mean()
    if penalty==0:
        return primary,torch.zeros_like(primary)
    rivals=[rival(row[1],codes(hyp[:length]),length,rng)
            for row,hyp,length in zip(part,logits.detach().argmax(-1).cpu().tolist(),t)]
    labels=[len(v)for v,k in rivals]
    alternative=np.zeros((len(rivals),max(labels)),dtype=np.int64)
    for i,(seq,_)in enumerate(rivals):
        alternative[i,:len(seq)]=seq
    weak=F.ctc_loss(logits.transpose(0,1),torch.from_numpy(alternative).cuda(),t,labels,reduction='none')
    widths=torch.tensor([k for _,k in rivals],device=x.device)
    separation=(weak-true)/widths.clamp_min(1)
    # Do not spend the epoch memorizing transcript noise in one channel.
    contrast=F.softplus(margin-separation).clamp_max(7.5)
    extra=torch.where(widths>0,contrast,0.).mean()
    return primary+penalty*extra,extra


@torch.inference_mode()
def report(model,pool):
    model.eval()
    c=Counter()
    for x,y,t,n,rows in batches(pool,56):
        logits=model(x)
        loss=F.ctc_loss(logits.log_softmax(-1).transpose(0,1),y,t,n)
        c['loss']+=float(loss)*len(t)
        for v,hyp,m in zip(rows,logits.argmax(-1).cpu().tolist(),t):
            ref=v[1]
            out=codes(hyp[:m])
            d,idx,ins=align(tuple(ref),tuple(out))
            holes=list(omissions(idx))
            c.update(n=1,characters=len(ref),edits=d,exact=int(d==0),deletions=idx.count(-1),
                     insertions=sum(ins),spans=len(holes),missing=sum(r-l for l,r in holes))
    return dict(c,loss=round(c['loss']/c['n'],6),per=round(c['edits']/c['characters'],6))


def utility(stats,first):
    if any(v['per']>first[k]['per']+.0015 or
           v['insertions']>1.16*first[k]['insertions']+3 for k,v in stats.items()):
        return 100.
    def score(r):
        return (r['per']+.008*r['loss']+
                (.22*r['deletions']+.18*r['insertions']+.75*r['missing'])/r['characters'])
    return sum(score(stats[k])*w for k,w in [('clean',.33),('rooms',.18),('conference',.29),('microphone',.2)])


def train(args):
    torch.set_num_threads(4)
    torch.manual_seed(SEED)
    torch.backends.cuda.matmul.allow_tf32=True
    rng=random.Random(SEED)
    negatives=random.Random(SEED+93)
    work=args.work
    folder=work/args.name
    initial=work/'dual5'
    assert folder.resolve()!=initial.resolve() and not (folder/'train.json').exists()
    (clean,rooms,talk,mic),valid,cfg,counts,registry=load_sets(work,args.parent)
    assert digest(initial/'reader.safetensors')==cfg['weights']
    folder.mkdir(exist_ok=True)
    save(folder/'registry.json',registry)
    model=Reader(**cfg['config']).cuda()
    model.load_state_dict(load_file(initial/'reader.safetensors'))
    center={k:v.detach().clone() for k,v in model.named_parameters()}
    opt=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.02,fused=True)
    best=float('inf')
    start=time.monotonic()
    history=[]
    for epoch in range(args.epochs+1):
        cost=hard=0.
        if epoch:
            opt.param_groups[0]['lr']=args.lr*(.15+.85*math.cos(.5*math.pi*(epoch-1)/args.epochs)**2)
            rows=mic+rng.sample(talk,args.talk)+rng.sample(clean,args.clean)+rng.sample(rooms,args.rooms)
            model.train()
            total=torch.zeros(2,device='cuda')
            for x,y,t,n,part in batches(rows,args.batch,rng):
                opt.zero_grad(set_to_none=True)
                loss,extra=objective(x,y,t,n,part,model,negatives,args.penalty,args.margin)
                radius=sum((v-center[k]).square().sum() for k,v in model.named_parameters())
                (loss+args.anchor*radius).backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(),3.)
                opt.step()
                total+=torch.stack([loss.detach(),extra.detach()])*len(t)
            cost,hard=(round(v,6) for v in (total/len(rows)).tolist())
            assert math.isfinite(cost+hard)
        orig={k:v.detach().clone() for k,v in model.state_dict().items()}
        params={k:v.half().contiguous().cpu() for k,v in orig.items()}
        model.load_state_dict(params)
        observed={k:report(model,rows0) for k,rows0 in valid.items()}
        model.load_state_dict(orig)
        if not epoch:
            base=observed
        grade=utility(observed,base)
        if grade<best:
            best=grade
            selected=epoch
            save_file(params,folder/'reader.safetensors')
        elapsed=round(time.monotonic()-start,2)
        history.append(dict(epoch=epoch,train=cost,rival=hard,score=grade,**observed))
        print(epoch,cost,hard,{k:(s['per'],s['spans'],s['insertions']) for k,s in observed.items()},
              round(grade,6),'best',selected,elapsed,flush=True)
        save(folder/'train.json',dict(config=cfg['config'],seed=SEED,device=torch.cuda.get_device_name(),
             torch=torch.__version__,levels=cfg['levels'],initial=cfg['weights'],split=counts,hold=cfg['hold'],
             weights=digest(folder/'reader.safetensors'),registry=digest(folder/'registry.json'),
             parameters=sum(v.numel() for v in params.values()),selected=selected,seconds=elapsed,
             sources=cfg['sources'],history=history,peakBytes=torch.cuda.max_memory_allocated(),
             settings={k:v for k,v in vars(args).items() if k not in ('work','parent')}))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('parent',type=Path)
    cli.add_argument('name')
    cli.add_argument('--clean',type=int,default=7900)
    cli.add_argument('--talk',type=int,default=5500)
    cli.add_argument('--rooms',type=int,default=3700)
    cli.add_argument('--epochs',type=int,default=8)
    cli.add_argument('--batch',type=int,default=52)
    cli.add_argument('--anchor',type=float,default=.00056)
    cli.add_argument('--lr',type=float,default=.00028)
    cli.add_argument('--penalty',type=float,default=.032)
    cli.add_argument('--margin',type=float,default=2.5)
    train(cli.parse_args())

