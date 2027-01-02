"""Fit a temporal omission detector. Select by genuine losses on disjoint TRAIN days."""
from pathlib import Path
import argparse,math,random,time
from collections import Counter
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import save_file
from absence19 import Missing,CONFIG,best
from missingdata19 import samples
from field19 import save,digest,load
from primary19 import PANELS

SEED=190714


def batches(cases,batch,rng=None):
    order=list(range(len(cases)))
    if rng:
        rng.shuffle(order)
    order.sort(key=lambda j:len(cases[j][0])//(32 if rng else 1))
    groups=[order[j:j+batch] for j in range(0,len(order),batch)]
    if rng:
        rng.shuffle(groups)
    for g in groups:
        rows=[cases[j] for j in g]
        lengths=torch.tensor([len(v) for v,*_ in rows])
        n=int(lengths.max())
        obs=np.zeros((len(g),n,36),'f')
        label=np.full((len(g),n,2),np.nan,'f')
        for i,(x,y,name,sha) in enumerate(rows):
            obs[i,:len(x)]=x
            label[i,:len(y)]=y
        yield torch.from_numpy(obs).cuda(),torch.from_numpy(label).cuda(),lengths,rows


def objective(logits,label,turn,gap):
    valid=torch.isfinite(label)
    target=torch.nan_to_num(label)
    weight=logits.new_tensor([turn,gap])
    loss=F.binary_cross_entropy_with_logits(logits,target,reduction='none',pos_weight=weight)
    size=valid.sum(1).clamp_min(28)
    return ((loss*valid).sum(1)/size).sum(1).mean()


def stats(rows):
    # A point inside an unrelated part of a positive clip is a false alarm.
    ranked=sorted(rows,reverse=True)
    n=sum(anywhere for p,center,anywhere in rows)
    found=0
    tight={}
    ap=0.
    best0=0.
    for i,(peak,center,anywhere) in enumerate(ranked,1):
        found+=center
        precision=found/i
        if center:
            ap+=precision/max(n,1)
        if i in (10,25,50,100,200,300,500):
            tight[str(i)]=dict(center=found,threshold=round(peak,6))
        best0=max(best0,2*found/(n+i))
    return dict(ap=round(ap,7),bestF=round(best0,6),n=len(rows),positive=n,found=found,targets=tight)


@torch.inference_mode()
def verify(net,rows,batch):
    groups=[[],[],[]]
    for x,y,lens,block in batches(rows,batch):
        pred=net(x,lens).sigmoid().cpu().numpy()
        for i,(a,b,name,sha) in enumerate(block):
            for k in range(2):
                if k and name==PANELS[0]:
                    continue
                j,p=best(pred[i,:len(a)],k)
                if k==0 and name==PANELS[0]:
                    groups[2].append((p,int(b[j,k]),int(b[:,k].max())))
                groups[k].append((p,int(b[j,k]),int(b[:,k].max())))
    return {key:stats(g) for key,g in zip(('turn','gap','overlapOnly'),groups)}


def run(args):
    assert __debug__ and torch.cuda.is_available()
    torch.manual_seed(SEED)
    torch.set_num_threads(2)
    start=time.monotonic()
    work=args.work
    root=work/args.out
    root.mkdir(exist_ok=True)
    weights=root/'absence.safetensors'
    if weights.is_file():
        raise FileExistsError('Choose a new training directory')
    splits,info=samples(args.work,args.augmented)
    config=dict(epochs=args.epochs,lr=args.lr,batch=args.batch,augmented=args.augmented,
                turn=args.turn,gap=args.gap,seed=SEED)
    print(info['stats'],config,flush=True)
    train=splits['train']
    nstep=math.ceil(len(train)/args.batch)
    model=Missing(**CONFIG).cuda()
    check=Missing(**CONFIG).cuda().eval()
    optimizer=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.025)
    scheduler=torch.optim.lr_scheduler.OneCycleLR(optimizer,max_lr=args.lr,epochs=args.epochs,
                                           steps_per_epoch=nstep,pct_start=.12)
    logs=[]
    high=-1.
    chosen=None
    inp=digest(work/'missing/input.json')
    count=sum(p.numel() for p in model.parameters())
    reg=root/'registry.json'
    save(reg,dict(days=info['days'],trace=info['source'],source=inp,index=info['index'],
            reader=info['reader'],activity=info['activity'],train=digest(Path(__file__)),
            trainPCM={k:sorted(set(z[-1] for z in v)) for k,v in splits.items()}))
    for epoch in range(1,args.epochs+1):
        model.train()
        total=torch.zeros((),device='cuda')
        for x,y,lengths,rows in batches(train,args.batch,random.Random(SEED+epoch)):
            optimizer.zero_grad(set_to_none=True)
            out=model(x,lengths)
            loss=objective(out,y,args.turn,args.gap)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),2.)
            optimizer.step()
            scheduler.step()
            total+=loss.detach()*len(rows)
        blob={k:v.detach().cpu().half().contiguous() for k,v in model.state_dict().items()}
        check.load_state_dict(blob)
        metric=verify(check,splits['validation'],args.batch)
        score=.52*metric['turn']['ap']+.26*metric['overlapOnly']['ap']+.22*metric['gap']['ap']
        logs.append(dict(epoch=epoch,held=metric,loss=round(float(total)/len(train),6),score=score))
        if score>high:
            high=score
            chosen=epoch
            save_file(blob,str(root/'proposed.safetensors'))
            (root/'proposed.safetensors').replace(weights)
        print(epoch,round(time.monotonic()-start,1),round(score,5),
              [(k,z['ap'],z['found'],z['positive'],z['targets'].get('100')) for k,z in metric.items()],
              'best',chosen,flush=True)
        save(root/'train.json',dict(kind='absence',history=logs,selected=chosen,score=high,
             weights=digest(weights),parameters=count,training=config,config=CONFIG,source=inp,
             registry=digest(reg),seconds=round(time.monotonic()-start,3)))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('out')
    p.add_argument('--augmented',action='store_true')
    p.add_argument('--epochs',type=int,default=15)
    p.add_argument('--batch',type=int,default=64)
    p.add_argument('--lr',type=float,default=.0034)
    p.add_argument('--turn',type=float,default=6.)
    p.add_argument('--gap',type=float,default=14.)
    run(p.parse_args())
