"""Speaker/group-separated CTC training, never reads an evaluation transcript."""
from pathlib import Path
from collections import Counter
from time import perf_counter
import argparse,hashlib,math,random
import torch
from torch.nn import functional as F
from safetensors.torch import save_file
import numpy as np

from field19 import save,digest,h,letters,fingerprint
from frames19 import read_frames
from ctc19 import Reader,inventory,labels
from phonetic13 import Index

SEED=190219


def datasets(work,models,names,hold=3):
    book=inventory(Index(models/'model/readings.gz'))
    register={'train':set(),'validation':set()}
    train=[]
    valid=[]
    count=Counter()
    for tag in names:
        assert tag in ('speech19','fleurstrain','aishelltrain','foreigntrain','conference19')
        levels,items=read_frames(work,tag)
        for r,x in items:
            text=letters(r['expected'])
            if tag in ('speech19','foreigntrain'):
                validation=r['speaker'] in (5,14,13)
            elif tag=='conference19':
                assert r['source']=='AISHELL-4-train' and r['split'] in ('train','validation')
                validation=r['split']=='validation'
            elif tag=='aishelltrain':
                validation=int(h(r['speaker'])[:5],16)%19<hold
            else:
                validation=int(h(text)[:5],16)%12==0
            phone=labels(r['expected'],book) if tag in ('foreigntrain','conference19') else [book.get(z,0) for z in text]
            if not phone or 0 in phone or len(phone)+sum(a==b for a,b in zip(phone,phone[1:]))>len(x):
                count['skip']+=1
                continue
            stage='validation' if validation else 'train'
            count[stage+'/'+tag]+=1
            register[stage].add(h(text))
            (valid if validation else train).append((x,phone,tag))
    assert not register['train']&register['validation']
    print('split',count,flush=True)
    return train,valid,count,levels,{k:sorted(v) for k,v in register.items()}


def batches(rows,n,rng=None):
    order=list(range(len(rows)))
    if rng:rng.shuffle(order)
    order.sort(key=lambda i:len(rows[i][0])//(25 if rng else 1))
    groups=[order[a:a+n] for a in range(0,len(rows),n)]
    if rng:rng.shuffle(groups)
    for ids in groups:
        subset=[rows[j] for j in ids]
        b=len(ids)
        lengths=[len(z[0]) for z in subset]
        labels=[len(z[1]) for z in subset]
        x=np.zeros((b,max(lengths),*subset[0][0].shape[1:]),np.float16)
        y=np.zeros((b,max(labels)),np.int64)
        for i,(features,phone,_) in enumerate(subset):
            x[i,:len(features)]=features
            y[i,:len(phone)]=phone
        yield torch.from_numpy(x).cuda(),torch.from_numpy(y).cuda(),lengths,labels,subset


def losses(model,x,y,frames,phones):
    logits=model(x)
    cost=F.ctc_loss(logits.log_softmax(-1).transpose(0,1),y,frames,phones,
                    reduction='mean',zero_infinity=False)
    return cost,logits


def codes(path):
    prev=-1
    result=[]
    for v in path:
        if v and v!=prev:
            result.append(v)
        prev=v
    return result


@torch.no_grad()
def validate(model,rows):
    from score17 import align
    stats=Counter()
    model.eval()
    for x,y,t,n,part in batches(rows,52):
        loss,z=losses(model,x,y,t,n)
        stats['loss']+=float(loss)*len(t)
        for row,obs,length in zip(part,z.argmax(-1).cpu().tolist(),t):
            ref,group=row[1],row[2]
            hyp=codes(obs[:length])
            err=align(tuple(ref),tuple(hyp))[0]
            stats.update(n=1,characters=len(ref),edits=err,hyp=len(hyp),exact=int(not err))
            stats['n/'+group]+=len(ref)
            stats['errors/'+group]+=err
    tally={k[2:]:round(stats['errors/'+k[2:]]/v,4) for k,v in stats.items() if k.startswith('n/')}
    return dict(loss=round(stats['loss']/stats['n'],6),per=round(stats['edits']/stats['characters'],6),
                exact=stats['exact'],n=stats['n'],characters=stats['characters'],edits=stats['edits'],
                hypothesis=stats['hyp'],bySource=tally)


def train(args):
    torch.set_num_threads(4)
    torch.manual_seed(SEED)
    torch.backends.cuda.matmul.allow_tf32=True
    rng=random.Random(SEED)
    train,dev,split,levels,registry=datasets(args.work,args.parent,args.sources,args.hold)
    robust=bool(getattr(args,'robust',False))
    if robust:
        room,far,extra,taps,groups=datasets(args.work/'rooms',args.parent,args.sources,args.hold)
        if levels!=taps or any(set(groups[k])-set(registry[k]) for k in groups):
            raise ValueError('Room split is inconsistent with clean supervision')
        train.extend(room)
        split.update({'room/'+k:v for k,v in extra.items()})
    folder=args.work/args.name
    folder.mkdir(exist_ok=True)
    save(folder/'registry.json',registry)
    config=dict(ntaps=len(levels),hidden=args.hidden,per_channel=args.channels,switch="foreigntrain" in args.sources)
    model=Reader(**config).cuda()
    initial=getattr(args,'initial',None)
    if initial:
        from safetensors.torch import load_file
        model.load_state_dict(load_file(initial),strict=True)
    opt=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.02,fused=True)
    history=[]
    best=1e6
    start=perf_counter()
    for epoch in range(1,args.epochs+1):
        opt.param_groups[0]['lr']=args.lr*(.12+.88*(.5+.5*math.cos(math.pi*(epoch-1)/args.epochs)))
        model.train()
        total=torch.zeros((),device='cuda')
        for x,y,t,n,part in batches(train,args.batch,rng):
            opt.zero_grad(set_to_none=True)
            loss,_=losses(model,x,y,t,n)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),4.)
            opt.step()
            total+=loss.detach()*len(n)
        check=validate(model,dev)
        if robust:
            check['augmented']=validate(model,far)
        history.append(dict(epoch=epoch,train=round(float(total)/len(train),6),**check))
        print(epoch,history[-1]['train'],check['per'],check['loss'],check['bySource'],round(perf_counter()-start,1),flush=True)
        if not math.isfinite(check['loss']):
            raise RuntimeError('CTC divergence')
        value=check['loss']+args.per_weight*check['per']
        if robust:
            aug=check['augmented']
            print('augmented',epoch,aug['per'],aug['bySource'],flush=True)
            value=.67*value+.33*(aug['loss']+args.per_weight*aug['per'])
        if value<best:
            best=value
            selected=epoch
            weights={k:v.detach().cpu().half().contiguous() for k,v in model.state_dict().items()}
            save_file(weights,folder/'reader.safetensors')
        save(folder/'train.json',dict(seed=SEED,device=torch.cuda.get_device_name(),config=config,torch=torch.__version__,
             hold=args.hold,perWeight=args.per_weight,levels=levels,learningRate=args.lr,epochs=args.epochs,batch=args.batch,parameters=sum(v.numel() for v in weights.values()),
             split=split,selected=selected,history=history,mix=weights['mix'].float().softmax(0).mean(1).tolist(),
             weights=digest(folder/'reader.safetensors'),registry=digest(folder/'registry.json'),
             initial=digest(initial) if initial else None,robust=robust,sources=args.sources,seconds=round(perf_counter()-start,2),peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    parser=argparse.ArgumentParser()
    parser.add_argument('work',type=Path)
    parser.add_argument('parent',type=Path)
    parser.add_argument('name')
    parser.add_argument('--robust',action='store_true')
    parser.add_argument('--initial',type=Path)
    parser.add_argument('--hidden',type=int,default=0)
    parser.add_argument('--channels',action='store_true')
    parser.add_argument('--hold',type=int,default=3)
    parser.add_argument('--per-weight',type=float,default=.1)
    parser.add_argument('--batch',type=int,default=48)
    parser.add_argument('--lr',type=float,default=.0035)
    parser.add_argument('--epochs',type=int,default=25)
    parser.add_argument('--sources',nargs='+',default=['speech19','fleurstrain'])
    train(parser.parse_args())

