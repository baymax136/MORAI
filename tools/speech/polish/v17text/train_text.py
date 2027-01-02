"""Retune the 1.7 width classifier on unknown positions, including hard nulls.

No extra inference tensors. Only the four existing seam and length arrays
change. The context graph, edit preference function and ASR are frozen.
"""
from pathlib import Path
import json, sys, math, time
from collections import Counter, defaultdict
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file, save_file

from pairs17 import make
from bundle16 import read,write,sha
from phonetic13 import HAN
from cuda16 import from_graph
from backend16 import graph
from corpus15 import h

SEED=171226


class Width(nn.Module):
    def __init__(self):
        super().__init__()
        self.seam=nn.Linear(576,160)
        self.length=nn.Linear(160,9)
        self.dropout=nn.Dropout(.14)

    def forward(self,x):
        return self.length(self.dropout(F.gelu(self.seam(self.dropout(x))))).float()


def examples(work,root,vocab):
    pools,info=make(work,root,vocab,False)
    reg=read(work/'pairs17-hashes.json')
    write(work/'text-registry.json',reg)
    parts={}
    for split,pairs in pools.items():
        rows={}
        for x,y,i,j,k,kind in pairs:
            if 8<=len(y)<=86:
                rows[y]=(-1,0,'intact')
        for x,y,i,j,k,kind in pairs:
            if x in rows or not 7<=len(x)<=86:
                continue
            if kind.startswith('gap'):
                if i!=j or not 1<=k-i<=8 or not 1<=i<len(x) or not HAN.fullmatch(x[i-1:i+1]):
                    continue
                rows[x]=(i,k-i,'gap')
            elif kind in ('extra','compound','sound','intrusion'):
                rows[x]=(-1,0,kind)
        parts[split]=[(s,*target) for s,target in rows.items()]
        info[split].update(used=dict(Counter(t for _,_,_,t in parts[split])),
                           widths=dict(Counter(k for _,_,k,_ in parts[split])))
    assert not set(reg['train'])&set(reg['dev'])
    return parts,info


@torch.no_grad()
def encode(net,vocab,weights,rows):
    def linear(z,key):
        return F.linear(z,weights[key+'.weight'],weights[key+'.bias'])
    bylen=defaultdict(list)
    for text,i,n,kind in rows:
        bylen[(len(text)+9)//8*8].append((text,i,n,kind))
    embeddings,info=[],[]
    for length,items in sorted(bylen.items()):
        for lo in range(0,len(items),128):
            chunk=items[lo:lo+128]
            ids=[]; targets=[]; masks=[]
            for x,pos,size,kind in chunk:
                ids.append([2]+[vocab.get(c.lower(),1) for c in x]+[3]+[0]*(length-len(x)-2))
                targets.append([pos,size,int(kind=='intact')])
                masks.append([0]+[int(bool(HAN.fullmatch(x[t-1:t+1]))) for t in range(1,len(x))]+[0]*(length-1-len(x)))
            seq=torch.tensor(ids,device='cuda')
            y=torch.tensor(targets,device='cuda')
            valid=torch.tensor(masks,device='cuda').bool()
            _,*hidden=net(seq)
            hidden=torch.cat(hidden,-1).float()
            def adjacent(z):
                a,b=z[:,:-1],z[:,1:]
                return torch.cat([a,b,a*b],-1)
            z=adjacent(F.gelu(linear(hidden,'project')))
            base=adjacent(F.gelu(linear(hidden,'reduction')))
            at=linear(F.gelu(linear(base,'join')),'intent').squeeze(-1)
            # There is no gap oracle at inference: compare the correct site
            # with the strongest competitors and an unselected control site.
            valid &= torch.arange(length-1,device='cuda')[None,:]!=y[:,0,None]
            near=at.masked_fill(~valid,-1e5).topk(3,dim=1).indices
            rand=torch.rand_like(at).masked_fill(~valid,-1).argmax(1)
            idx=torch.cat([y[:,0,None].clamp_min(0),near,rand[:,None]],dim=1)
            b=torch.arange(len(chunk),device='cuda')[:,None]
            keep=valid[b,idx]
            keep[:,0]=y[:,1]>0
            target=y[:,1,None]*torch.tensor([1,0,0,0,0],device='cuda')
            target.masked_fill_(~keep,-1)
            embeddings.append(z[b,idx].half())
            info.append(torch.cat([target,y[:,2:]],dim=1))
    return torch.cat(embeddings),torch.cat(info)


def loss_fn(scores,y):
    target=y[:,:5]
    absent=scores[:,:,0]
    logit=torch.logsumexp(scores[:,:,1:],-1)-absent
    pos=(target[:,0]>0)
    real=(target>=0)
    hard=F.binary_cross_entropy_with_logits(logit,(target>0).float(),reduction='none')
    weight=1+pos[:,None]*torch.tensor([2.,0.,0.,0.,0.],device='cuda')+1.5*y[:,5,None]
    detect=(hard*real*weight).sum()/real.sum().clamp(min=1)
    rival=logit[:,1:].masked_fill(~real[:,1:],-30).amax(-1)
    pair=(F.softplus(rival-logit[:,0]+1.2)*pos).mean()
    width=F.cross_entropy(scores[:,0,1:],target[:,0].clamp_min(1)-1,reduction='none',label_smoothing=.035)
    return detect+.38*pair+.88*(width*pos).mean()


@torch.no_grad()
def measure(model,dev):
    x,y=dev
    model.eval()
    scores=torch.cat([model(a.float()) for a in x.split(768)])
    valid=y[:,:5]>=0
    positives=y[:,0]>0
    long=y[:,0]>=2
    intact=(y[:,5]==1)&valid.any(-1)
    margin=torch.logsumexp(scores[:,:,1:],-1)-scores[:,:,0]
    best=margin.masked_fill(~valid,-1e4).argmax(1)
    width=scores[:,0,1:].argmax(-1)+1
    found=positives & (best==0) & (margin[:,0]>0)
    test=margin[:,1:].masked_fill(~valid[:,1:],-1e4).amax(1)
    result=dict(loss=round(float(loss_fn(scores,y)),6),
                gaps=int(positives.sum()),validIntact=int(intact.sum()),
                intactAlarms=int((intact&(test>0)).sum()),
                intactStrongAlarms=int((intact&(test>2)).sum()),
                exactWidth=int(((width==y[:,0])&positives).sum()),long=int(long.sum()),
                localized=int(found.sum()),jointLong=int((found&long&(width==y[:,0])).sum()))
    return result


def train(work,old):
    start=time.perf_counter()
    torch.set_num_threads(3)
    torch.manual_seed(SEED)
    cfg=read(old/'model/generator.json')
    checkpoint=old/'MORAI-Polish-1.7.safetensors'
    assert cfg['version']=='1.7' and cfg['checkpoint']==sha(checkpoint)
    vocab=read(old/'model/characters.json')
    params={k:v.float().cuda() for k,v in load_file(checkpoint).items()}
    model=Width().cuda()
    model.load_state_dict({k:params[k] for k in model.state_dict()})
    rows,counts=examples(work,old,vocab)
    print(counts,flush=True)
    net=from_graph(*graph(old/'model',cfg),len(vocab))
    dev=encode(net,vocab,params,rows['dev'])
    x,y=encode(net,vocab,params,rows['train'])
    del net
    torch.cuda.empty_cache()
    meta=dict(parent=cfg['checkpoint'],seed=SEED,tuned=sum(p.numel() for p in model.parameters()),
              device=torch.cuda.get_device_name(),torch=torch.__version__,epochs=14,batch=384,examples=counts,
              registry=sha(work/'text-registry.json'),trace=[])
    opt=torch.optim.AdamW(model.parameters(),fused=True,betas=(.9,.99),weight_decay=.04)
    steps=math.ceil(len(x)/meta['batch'])
    best=math.inf
    for epoch in range(meta['epochs']+1):
        if epoch:
            model.train()
            for j,k in enumerate(torch.randperm(len(x),device='cuda').split(meta['batch'])):
                step=(epoch-1)*steps+j+1
                opt.param_groups[0]['lr']=.00115*min(1,step/72)*(.08+.92*math.cos(.5*math.pi*step/(meta['epochs']*steps)))
                opt.zero_grad(set_to_none=True)
                loss=loss_fn(model(x[k].float()),y[k])
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(),1.8,error_if_nonfinite=True)
                opt.step()
        metrics=measure(model,dev)
        metrics.update(epoch=epoch,elapsed=round(time.perf_counter()-start,2))
        score=metrics['loss']+.0025*metrics['intactStrongAlarms']
        meta['trace'].append(metrics)
        print(metrics,flush=True)
        if score<best:
            path=work/'width.safetensors'
            save_file({k:v.detach().half().cpu() for k,v in model.state_dict().items()},str(path))
            best=score
            meta.update(selected=epoch,weights=sha(path))
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        write(work/'train-width.json',meta)


if __name__=='__main__':
    train(*map(Path,sys.argv[1:]))
