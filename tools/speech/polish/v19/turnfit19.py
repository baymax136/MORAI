"""Learn the edit plan of one spontaneous repair. No free text generation."""
from pathlib import Path
import argparse,math,time,random
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import load,save,digest
from turnpairs19 import SEED
from turnspan19 import LABELS,CLASSES,KEEP,OUT,CUE,NEW,REASON,TRAIL
from fit19 import Head,batches

CONFIG={'basic':(144,256,3,LABELS+CLASSES),'slim':(128,224,2,LABELS+CLASSES),
        'wide':(192,352,3,LABELS+CLASSES)}


def objective(logits,labels,at,targets):
    mode,lengths=targets.unbind(1)
    valid=mode>0
    roles=logits[:,:,:LABELS]
    cls=logits[:,0,LABELS:]
    classes=F.cross_entropy(cls,mode,reduction='none')
    # Pay extra for deleting the wrong complement or explanation. Clean
    # examples provide dense all-keep supervision even when no cue occurs.
    w=roles.new_tensor([1.,1.5,1.2,1.5,2.6,2.8])
    x=F.cross_entropy(roles.transpose(1,2),labels,weight=w,reduction='none')
    token=x.sum(1)/(lengths-2)+.08*x.amax(1)
    loss=classes*.56+token
    pred=cls.argmax(-1)
    marks=roles.argmax(-1)
    hit=((marks==labels)|(labels==-100)).all(1)
    # For rendering, interchangeable keep/new or out/cue are equivalent
    # only on basic plans where a trailing phrase never moves.
    remap=roles.new_tensor([0,1,1,0,2,3],dtype=torch.long)
    mapped=(remap[marks]==remap[labels.clamp_min(0)])|(labels==-100)
    moved=((labels==REASON)|(labels==TRAIL)).any(-1)
    exact=mapped.all(1)&(hit|~moved)&(marks==NEW).any(-1)
    det=pred==mode
    action=(pred>0)&(marks==OUT).any(-1)&(marks==NEW).any(-1)
    metrics=torch.stack([loss.detach(),det,det&(~valid|hit),action&exact&valid,~valid,(~valid)&action,
                         valid,hit&valid,(marks==labels).sum(1)/(lengths-2),
                         valid&action&~exact,action&exact&moved,moved],dim=0)
    return loss.mean(),metrics.sum(dim=1)


def epoch(net,cache,files,step,rng=None,opt=None,adjust=None):
    net.train(opt is not None)
    count=0
    total=torch.zeros(12,device='cuda')
    for i,(x,f,r,y,b,t) in enumerate(batches(cache,files,step,rng)):
        if opt is not None:
            opt.zero_grad(set_to_none=True)
            opt.param_groups[0]['lr']=adjust(i)
        with torch.set_grad_enabled(opt is not None):
            with torch.autocast('cuda',dtype=torch.bfloat16,enabled=opt is not None):
                z=net(x,f,r,t[:,1])
            loss,stats=objective(z,y,b,t)
        if opt is not None:
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),2.)
            opt.step()
        total+=stats
        count+=x.size(0)
    v=total.cpu().tolist()
    return dict(n=count,loss=round(v[0]/count,6),kind=round(v[1]/count,5),exact=round(v[2]/count,5),
              editExact=round(v[3]/max(v[6],1),5),clean=int(v[4]),altered=int(v[5]),
              region=round(v[7]/max(v[6],1),5),tags=round(v[8]/count,5),
              wrong=int(v[9]),moved=int(v[11]),movedExact=int(v[10]))


def train(args):
    started=time.perf_counter()
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.108)
    torch.backends.cuda.matmul.allow_tf32=True
    torch.manual_seed(SEED)
    rng=random.Random(SEED)
    root=args.work/args.kind
    assert load(root/'isolation.json')['training']==digest(root/'examples.json')
    cache=root/'embeddings'
    files=load(cache/'index.json')
    assert files['source']==digest(root/'examples.json')
    assert files['features']==digest(Path(__file__).with_name('spans19.py'))
    for row in files['train']+files['valid']:
        assert row['sha']==digest(cache/row['path'])
    name=args.name
    out=args.work/name
    out.mkdir(exist_ok=True)
    cfg=CONFIG[args.layout]
    head=Head(cfg).cuda()
    parent=None
    if args.initial:
        from safetensors.torch import load_file
        parent=digest(args.initial)
        head.load_state_dict(load_file(args.initial),strict=True)
    parameters=sum(z.numel() for z in head.parameters())
    print(name,cfg,parameters,torch.cuda.get_device_name(),flush=True)
    opt=torch.optim.AdamW(head.parameters(),lr=args.lr,weight_decay=.035,fused=True)
    steps=sum(math.ceil(item['size']/args.batch) for item in files['train'])
    best=1.e6
    history=[]
    for ep in range(1,args.epochs+1):
        def lr(i):
            t=(ep-1)+i/steps
            warmup=.42
            s=min(1.,max(0.,(t-warmup)/(args.epochs-warmup)))
            return args.lr*min(.05+t/warmup,1.)*(.045+.955*.5*(1+math.cos(math.pi*s)))
        tr=epoch(head,cache,files['train'],args.batch,rng,opt,lr)
        val=epoch(head,cache,files['valid'],args.batch)
        history.append(dict(epoch=ep,train=tr,validation=val))
        metric=val['loss']-.55*val['editExact']+4*val['altered']/val['clean']+1.1*val['wrong']/val['n']
        if not math.isfinite(metric):
            raise RuntimeError('Training diverged')
        if metric<best:
            chosen=ep
            best=metric
            weights={k:v.detach().half().cpu().contiguous() for k,v in head.state_dict().items()}
            save_file(weights,out/'head.safetensors')
        elapsed=round(time.perf_counter()-started,2)
        print(ep,tr['loss'],val,chosen,elapsed,flush=True)
        save(out/'train.json',dict(kind=args.kind,device=torch.cuda.get_device_name(),torch=torch.__version__,
                seed=SEED,initial=parent,code={p:digest(Path(__file__).with_name(p+'.py'))
                for p in ('turnfit19','turnembed19','turnspan19','turnaudit19','fit19','embed19','spans19')},config=cfg,layout=args.layout,parameters=parameters,epochs=args.epochs,batch=args.batch,
                lr=args.lr,selected=chosen,source=load(root/'manifest.json'),weights=digest(out/'head.safetensors'),
                history=history,seconds=elapsed,cacheSeconds=files['seconds'],peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('kind')
    p.add_argument('name')
    p.add_argument('--layout',default='basic',choices=CONFIG)
    p.add_argument('--batch',type=int,default=128)
    p.add_argument('--initial',type=Path)
    p.add_argument('--epochs',type=int,default=11)
    p.add_argument('--lr',type=float,default=.00079)
    train(p.parse_args())
