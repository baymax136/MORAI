"""Multi-mask and partially completed span training, keeping the original matrix size."""
from pathlib import Path
import math,random,sys,time
from collections import defaultdict
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from pairs17 import make
from bundle16 import read,write,sha
from backend16 import graph
from cuda16 import from_graph

SEED=171227


@torch.no_grad()
def features(net,params,items,vocab,train):
    rng=random.Random(SEED)
    groups=defaultdict(list)
    count=0
    for x,y,i,j,k,kind in items:
        if j!=i or not kind.startswith('gap') or k<=i:
            continue
        n=k-i
        length=(len(y)+9)//8*8
        seq=[2]+[vocab.get(c.lower(),1) for c in y]+[3]+[0]*(length-len(y)-2)
        for trial in range(2 if train and n>=3 else 1):
            masked=seq.copy()
            missing=list(range(i+1,k+1))
            if trial:
                # Mix left, right and confidence-order prefixes.
                remain=rng.randint(1,n-1)
                mode=rng.randrange(3)
                missing=[missing[:remain],missing[-remain:],rng.sample(missing,remain)][mode]
            for pos in missing:
                masked[pos]=4
            groups[length].append((masked,seq,count,n))
            count+=1
    result=[[] for _ in range(4)]
    for length,rows in sorted(groups.items()):
        for start in range(0,len(rows),120):
            chunk=rows[start:start+120]
            a,b,c,d=zip(*chunk)
            seq=torch.tensor(a,device='cuda')
            label=torch.tensor(b,device='cuda')
            mask=seq==4
            logits,*states=net(seq)
            z=torch.cat([t[mask].float() for t in states],-1)
            projection=F.gelu(F.linear(z,params['reduction.weight'],params['reduction.bias']))
            example=mask.nonzero()[:,0]
            for pool,v in zip(result,(logits[mask],projection.half(),label[mask],
                         torch.tensor(list(zip(c,d)),device='cuda')[example])):
                pool.append(v)
    return tuple(torch.cat(x) for x in result),count


def compute(head,table,logits,features):
    return logits.float()+F.linear(head(features.float()),table)


@torch.no_grad()
def evaluate(head,table,dev):
    (logits,h,y,meta),count=dev
    z=torch.cat([compute(head,table,a,b) for a,b in zip(logits.split(768),h.split(768))])
    loss=F.cross_entropy(z,y,reduction='none')
    ok=z.argmax(1)==y
    failures=torch.zeros(count,dtype=torch.long,device='cuda')
    width=torch.zeros_like(failures)
    width.scatter_(0,meta[:,0],meta[:,1])
    failures.scatter_add_(0,meta[:,0],(~ok).long())
    return dict(masks=len(y),accuracy=int(ok.sum()),exact=int((failures==0).sum()),n=count,
                multiExact=int(((failures==0)&(width>=2)).sum()),multi=int((width>=2).sum()),
                longNll=float(loss[meta[:,1]>=4].mean()),nll=float(loss.mean()))


def train(work,old):
    started=time.perf_counter()
    torch.manual_seed(SEED)
    torch.set_num_threads(3)
    cfg=read(old/'model/generator.json')
    path=old/'MORAI-Polish-1.7.safetensors'
    assert cfg['checkpoint']==sha(path)
    vocab=read(old/'model/characters.json')
    rows,_=make(work,old,vocab,False)
    assert read(work/'pairs17-hashes.json')==read(work/'text-registry.json')
    params={k:v.float().cuda() for k,v in load_file(path).items()}
    net=from_graph(*graph(old/'model',cfg),len(vocab))
    table=net.word.weight.detach().float()
    head=nn.Linear(256,768).cuda()
    state={k:params['rebuild.'+k] for k in head.state_dict()}
    head.load_state_dict(state)
    dev=features(net,params,rows['dev'],vocab,False)
    (a,b,y,t),count=features(net,params,rows['train'],vocab,True)
    del net
    torch.cuda.empty_cache()
    print(count,len(y),flush=True)
    epochs,batch=6,768
    meta=dict(parent=cfg['checkpoint'],device=torch.cuda.get_device_name(),seed=SEED,epochs=epochs,batch=batch,
              tuned=sum(p.numel() for p in head.parameters()),samples=count,masks=len(y),trace=[])
    steps=math.ceil(len(y)/batch)
    opt=torch.optim.AdamW(head.parameters(),fused=True,weight_decay=.035)
    best=math.inf
    for epoch in range(epochs+1):
        if epoch:
            for j,ix in enumerate(torch.randperm(len(y),device='cuda').split(batch)):
                step=(epoch-1)*steps+j+1
                opt.param_groups[0]['lr']=.00046*min(1,step/55)*(.08+.92*math.cos(.5*math.pi*step/(epochs*steps)))
                opt.zero_grad(set_to_none=True)
                z=F.dropout(b[ix].float(),.12)
                score=compute(head,table,a[ix],z)
                base=a[ix].float()+F.linear(F.linear(z,state['weight'],state['bias']),table)
                loss=F.cross_entropy(score,y[ix])+.047*(score-base).square().mean()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(head.parameters(),2,error_if_nonfinite=True)
                opt.step()
        row=evaluate(head,table,dev)
        row.update(epoch=epoch,elapsed=round(time.perf_counter()-started,2))
        meta['trace'].append(row)
        print(row,flush=True)
        value=row['nll']+.45*row['longNll']-.001*row['multiExact']
        if value<best:
            best=value
            target=work/'rebuild.safetensors'
            save_file({'rebuild.'+k:v.detach().half().cpu() for k,v in head.state_dict().items()},str(target))
            meta.update(selected=epoch,weights=sha(target))
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        write(work/'train-rebuild.json',meta)


if __name__=='__main__':
    train(*map(Path,sys.argv[1:]))
