"""Supervised span training. Optimize and export actual FP16 parameter arrays."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import argparse,math,time,random,sys
from collections import Counter
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import load,save,digest
from spans19 import FEATURES,CONFIG
from dataset19 import SEED


class Block(nn.Module):
    def __init__(self,d,hidden):
        super().__init__()
        self.triplet=nn.Linear(d,3*d)
        self.bias=nn.Embedding(162,8)
        nn.init.normal_(self.bias.weight,std=.05)
        self.out=nn.Linear(d,d)
        self.n1=nn.LayerNorm(d)
        self.inner=nn.Linear(d,hidden)
        self.outer=nn.Linear(hidden,d)
        self.n2=nn.LayerNorm(d)

    def forward(self,x,relation,pad):
        batch,n,d=x.shape
        q,k,v=self.triplet(x).view(batch,n,3,8,-1).permute(2,0,3,1,4).unbind(0)
        bias=self.bias(relation).permute(0,3,1,2)+pad
        p=((q@k.transpose(-1,-2)).float()*(q.size(-1)**-.5)+bias).softmax(-1)
        att=(p.to(v.dtype)@v).transpose(1,2).reshape(batch,n,d)
        y=self.n1(x+F.dropout(self.out(att),.1,self.training))
        z=F.gelu(self.inner(y),approximate='tanh')
        return self.n2(y+F.dropout(self.outer(z),.1,self.training))


class Head(nn.Module):
    def __init__(self,config):
        super().__init__()
        d,hidden,depth,k=config
        self.mix=nn.Parameter(torch.zeros(3,768))
        self.input=nn.Linear(768+FEATURES,d)
        self.scale=nn.LayerNorm(d)
        self.layers=nn.ModuleList(Block(d,hidden) for _ in range(depth))
        self.label=nn.Linear(d,k)

    def forward(self,x,f,r,lens):
        mix=self.mix.float().softmax(0)
        z=(x*mix).sum(-2)
        z=F.dropout(z,.08,self.training)
        a=self.scale(self.input(torch.cat([z,f],-1)))
        pad=(torch.arange(a.size(1),device=a.device)[None,:]>=lens[:,None])[:,None,None,:].float()*-1.e4
        for layer in self.layers:
            a=layer(a,r,pad)
        return self.label(a).float()


def objective(logits,labels,at,targets):
    n,t,_=logits.shape
    k=at.size(1)
    mode,lengths=targets.unbind(1)
    valid=mode>0
    roles=logits[:,:,:6]
    index=torch.arange(t,device=logits.device)
    edge=logits[:,:,6:6+k].transpose(1,2)
    edge=edge.masked_fill(((index[None,:]>=lengths[:,None])|(index[None,:]==0))[:,None,:],-1.e4)
    cls=logits[:,0,6+k:9+k]
    classes=F.cross_entropy(cls,mode,reduction='none')
    token=F.cross_entropy(roles.transpose(1,2),labels,reduction='none').sum(1)/(lengths-2)
    boundary=F.cross_entropy(edge.transpose(1,2),at,reduction='none').mean(1)*valid
    loss=classes*.75+token+boundary
    if k==6:
        width=logits[:,0,9+k:]
        width_label=(at[:,2]-at[:,1]-1).clamp(0,width.shape[1]-1)
        loss=loss+.25*F.cross_entropy(width,width_label,reduction='none')*(mode==1)
    pred=cls.argmax(-1)
    hit=((edge.argmax(-1)==at).all(1)&valid)
    det=pred==mode
    metrics=torch.stack([loss.detach(),det,det&(~valid|hit),det&hit,~valid,(~valid)&~det,
                         valid,hit,(roles.argmax(-1)==labels).sum(1)/(lengths-2)],dim=0)
    return loss.mean(),metrics.sum(dim=1)


def read_cached(path):
    with np.load(path,allow_pickle=False) as pack:
        return [torch.from_numpy(pack[k]) for k in ['states','scales','features','relation','roles','boundaries','targets']]


def batches(cache,files,step,rng):
    order=list(files)
    if rng:
        rng.shuffle(order)
    with ThreadPoolExecutor(1) as workers:
        pending=workers.submit(read_cached,cache/order[0]['path'])
        for j,meta in enumerate(order):
            tensors=pending.result()
            if j+1<len(order):
                pending=workers.submit(read_cached,cache/order[j+1]['path'])
            ids=list(range(meta['size']))
            if rng:
                rng.shuffle(ids)
            for offset in range(0,len(ids),step):
                idx=torch.tensor(ids[offset:offset+step])
                x,s,f,r,y,b,t=[z.index_select(0,idx).cuda(non_blocking=True) for z in tensors]
                yield x.float()*s,f.float(),r.long(),y.long(),b.long(),t.long()


def epoch(net,cache,files,step,rng=None,opt=None,adjust=None):
    net.train(opt is not None)
    count=0
    total=torch.zeros(9,device='cuda')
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
              region=round(v[7]/max(v[6],1),5),tags=round(v[8]/count,5))


def train(args):
    started=time.perf_counter()
    torch.set_num_threads(4)
    torch.backends.cuda.matmul.allow_tf32=True
    torch.manual_seed(SEED)
    rng=random.Random(SEED)
    root=args.work/('text-'+args.kind)
    cache=root/'embeddings'
    files=load(cache/'index.json')
    assert files['source']==digest(root/'examples.json')
    assert files['features']==digest(Path(__file__).with_name('spans19.py'))
    for row in files['train']+files['valid']:
        assert row['sha']==digest(cache/row['path'])
    name=args.name
    out=args.work/name
    out.mkdir(exist_ok=True)
    cfg=CONFIG[args.layout][args.kind]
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
        metric=val['loss']-.45*val['editExact']+.75*val['altered']/val['clean']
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
                seed=SEED,initial=parent,config=cfg,layout=args.layout,parameters=parameters,epochs=args.epochs,batch=args.batch,
                lr=args.lr,selected=chosen,source=load(root/'manifest.json'),weights=digest(out/'head.safetensors'),
                history=history,seconds=elapsed,cacheSeconds=files['seconds'],peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('kind',choices=['context','revision'])
    p.add_argument('name')
    p.add_argument('--layout',default='dual3')
    p.add_argument('--batch',type=int,default=128)
    p.add_argument('--initial',type=Path)
    p.add_argument('--epochs',type=int,default=13)
    p.add_argument('--lr',type=float,default=.00095)
    train(p.parse_args())
