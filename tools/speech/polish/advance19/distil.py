"""Preserve older explicit repairs while adapting to informal restarts.

Keep the original model width and bank serialization. The teacher is used
only during fitting. Distil its probabilities for decisions consistent
with the synthetic labels, giving extra weight to literal negatives and
to existing explicit plans with trailing nouns or explanations.
"""
import argparse,math,random,time
from pathlib import Path
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from fit19 import Head,batches
from turnfit19 import objective,epoch,CONFIG
from turnspan19 import LABELS,IMPLICIT,REPEAT
from field19 import digest,load,save

SEED=1912700
HERE=Path(__file__).resolve().parent
TOOLS=HERE.parent/'v19'
TEMPERATURE=2.6


def penalty(student,teacher,labels,targets):
    temp=TEMPERATURE
    def kl(left,right):
        return F.kl_div(F.log_softmax(left/temp,dim=-1),F.softmax(right/temp,dim=-1),
                        reduction='none').sum(-1)*temp**2
    cls=targets[:,0]
    a,b=student[:,0,LABELS:],teacher[:,0,LABELS:]
    x,y=student[:,:,:LABELS],teacher[:,:,:LABELS]
    intact=(cls==0)
    correct=(b.argmax(-1)==cls)
    keep=(y.argmax(-1)==labels)
    previous=(cls!=IMPLICIT)&(cls!=REPEAT)
    # Soft class targets preserve the margin of known plans, but the
    # original label remains authoritative where the teacher is wrong.
    w=(correct.float()+.15*previous)*(1.+intact.float()+.7*previous)
    r=kl(a,b)*w
    t=kl(x,y)*keep*(1.+(labels>3).float()*1.7)
    t=t.sum(1)/keep.sum(1).clamp_min(1)
    return (.54*r+t*(1.+.65*previous)).mean()


def fit(args):
    root=args.work/args.panel
    target=args.work/args.target
    t0=time.perf_counter()
    rng=random.Random(SEED)
    torch.manual_seed(SEED)
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.102)
    torch.backends.cuda.matmul.allow_tf32=True
    cache=root/'embeddings'
    files=load(cache/'index.json')
    source=load(root/'manifest.json')
    assert files['features']==digest(TOOLS/'spans19.py')
    assert files['source']==source['sha']==digest(root/'examples.json')
    assert load(root/'isolation.json')['training']==files['source']==load(root/'additional.json')['source']
    assert files['encode']==digest(TOOLS/'turnembed19.py')
    assert all(digest(cache/r['path'])==r['sha']for r in files['train']+files['valid'])
    cfg=CONFIG['wide']
    initial=load_file(args.initial)
    nets=[]
    for i in range(2):
        head=Head(cfg).cuda()
        head.load_state_dict(initial,strict=True)
        nets.append(head)
    teacher,net=nets
    teacher.eval().requires_grad_(False)
    count=sum(z.numel() for z in net.parameters())
    assert count==1015643
    target.mkdir(exist_ok=False)
    learned=[p for p in net.parameters() if p.requires_grad]
    opt=torch.optim.AdamW(learned,lr=args.lr,weight_decay=.025,fused=True)
    steps=sum(math.ceil(row['size']/args.batch)for row in files['train'])
    history=[]
    winner=float('inf')
    ident={p.name:digest(p) for p in [Path(__file__),*(TOOLS/(k+'.py')for k in
           ('turnfit19','turnspan19','turnembed19','fit19','embed19','spans19','turnaudit19'))]}
    validation=epoch(teacher,cache,files['valid'],args.batch)
    print('initial',validation,flush=True)
    for ep in range(args.epochs):
        net.train()
        losses=torch.zeros(3,device='cuda')
        for j,(x,f,r,y,b,t) in enumerate(batches(cache,files['train'],args.batch,rng)):
            opt.zero_grad(set_to_none=True)
            ratio=(ep+j/steps)/args.epochs
            lr=args.lr*min(1.,.07+ratio*13.)*(.05+.95*.5*(1.+math.cos(math.pi*ratio)))
            opt.param_groups[0]['lr']=lr
            with torch.autocast('cuda',dtype=torch.bfloat16):
                pred=net(x,f,r,t[:,1])
                with torch.no_grad():ref=teacher(x,f,r,t[:,1])
            data,_=objective(pred,y,b,t)
            teacher_loss=penalty(pred,ref,y,t)
            loss=data+args.anchor*teacher_loss
            loss.backward()
            torch.nn.utils.clip_grad_norm_(learned,1.8)
            opt.step()
            losses+=torch.stack([loss.detach(),data.detach(),teacher_loss.detach()])
        # Report validation using the actual shipped FP16 weights.
        probe=Head(cfg).cuda()
        weights={k:v.detach().half().contiguous() for k,v in net.state_dict().items()}
        probe.load_state_dict(weights,strict=True)
        test=epoch(probe,cache,files['valid'],args.batch)
        del probe
        measures=(losses/steps).cpu().tolist()
        history.append(dict(epoch=ep+1,train=measures,validation=test))
        metric=(test['loss']+.61*(1.-test['editExact'])+
                7.7*test['altered']/max(test['clean'],1)+1.4*test['wrong']/test['n'])
        if not math.isfinite(metric) or not all(math.isfinite(t)for t in measures):raise ArithmeticError
        if metric<winner:
            chosen=ep+1
            winner=metric
            save_file({k:v.cpu()for k,v in weights.items()},target/'head.safetensors')
        elapsed=round(time.perf_counter()-t0,2)
        print(ep+1,round(measures[0],6),test,chosen,elapsed,flush=True)
        save(target/'train.json',dict(kind=args.panel,seed=SEED,code=ident,
             initial=digest(args.initial),device=torch.cuda.get_device_name(),torch=torch.__version__,
             config=cfg,layout='wide',parameters=count,epochs=args.epochs,batch=args.batch,lr=args.lr,
             temperature=TEMPERATURE,anchor=args.anchor,initialScores=validation,selected=chosen,
             source=source,weights=digest(target/'head.safetensors'),history=history,seconds=elapsed,
             cacheSeconds=files['seconds'],peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for k in ('work','initial'):p.add_argument(k,type=Path)
    for k in ('panel','target'):p.add_argument(k)
    p.add_argument('--lr',type=float,default=.000074)
    p.add_argument('--epochs',type=int,default=7)
    p.add_argument('--batch',type=int,default=112)
    p.add_argument('--anchor',type=float,default=.21)
    fit(p.parse_args())
