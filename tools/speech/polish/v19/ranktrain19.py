"""Four independently shuffled small risk models trained on actual ASR alternatives."""
from pathlib import Path
import argparse,time
from collections import Counter
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import digest,load,save
from choicedata19 import TRAINING,samples
from preference19 import CONFIG,predict,shapes,scores

SEED=191203


class Linear(nn.Module):
    def __init__(self,n,m,k):
        super().__init__()
        self.weight=nn.Parameter(torch.empty(k,n,m))
        self.bias=nn.Parameter(torch.zeros(k,1,m))
        for v in self.weight:
            nn.init.xavier_normal_(v)

    def forward(self,x):
        return x@self.weight+self.bias


class Ensemble(nn.Module):
    def __init__(self,inputs,width,hidden,outputs,replicas):
        super().__init__()
        self.register_buffer('center',torch.zeros(inputs))
        self.register_buffer('scale',torch.ones(inputs))
        self.layer0=Linear(inputs,width,replicas)
        self.layer1=Linear(width,hidden,replicas)
        self.layer2=Linear(hidden,outputs,replicas)

    @torch.no_grad()
    def normalize(self,x):
        self.center.copy_(x.mean(0))
        self.scale.copy_(x.std(0).clamp_min(.075).reciprocal())

    def forward(self,x):
        v=((x-self.center)*self.scale).clamp(-4.,4.)
        if self.training:
            v=F.dropout(v+.04*torch.randn_like(v),.06)
        v=F.dropout(F.silu(self.layer0(v)),.21,self.training)
        v=F.dropout(F.silu(self.layer1(v)),.13,self.training)
        return self.layer2(v)


def labels(meta):
    return np.where(meta[:,3]==1,2,np.where(meta[:,4]<0,0,1))


def evaluate(x,y,state):
    prob=predict({k:v.float().numpy() for k,v in state.items()},x)
    margin=scores(prob)
    best=np.argsort(-margin)
    classes=labels(y)
    average=prob.mean(0)
    target=classes==2
    nll=-np.log(average[np.arange(len(y)),classes].clip(1e-6)).mean()
    reward=target.astype(np.float64)-(classes==0)*1.55
    precision=np.cumsum(target[best])/np.arange(1,len(y)+1)
    ap=precision[target[best]].sum()/max(1,target.sum())
    focus={}
    for m in (10,20,50,100):
        sel=best[:m]
        if m>len(sel):
            continue
        focus[str(m)]=dict(complete=int(target[sel].sum()),worse=int((classes[sel]==0).sum()),
                           delta=int(y[sel,4].sum()),score=round(float(margin[sel[-1]]),6))
    cheap=reward[best[:min(80,len(y))]].mean()
    num=min(len(y),max(60,len(y)//5))
    ranking=reward[best[:num]].mean()
    value=.46*ap-.22*nll+.2*ranking+.12*cheap
    return dict(ap=round(float(ap),6),nll=round(float(nll),6),top=focus,score=round(float(value),7))


def run(args):
    assert __debug__ and torch.cuda.is_available()
    torch.set_num_threads(2)
    torch.manual_seed(SEED)
    t=time.monotonic()
    folder=args.work/args.tag
    folder.mkdir(exist_ok=True)
    checkpoint=folder/'choice.safetensors'
    if checkpoint.exists():
        raise FileExistsError(checkpoint)
    x,meta,reg=samples(args.work,args.parent,args.reader,args.panels,args.partial)
    hold=meta[:,1]==1
    assert np.any(hold) and not np.any(meta[hold,2]) and not np.any(~np.isfinite(x))
    train=~hold
    if args.original:
        train&=meta[:,2]==0
    registry=folder/'registry.json'
    save(registry,reg)
    counts={}
    for k,s in [('train',train),('validation',hold)]:
        counts[k]=dict(n=int(s.sum()),categories=np.bincount(labels(meta[s]),minlength=3).tolist(),
                       primary=int((meta[s,2]==0).sum()),pcm=len(reg['pcm'][k]))
    config=dict(epochs=args.epochs,seed=SEED,lr=args.lr,schedule='onecycle',batch=args.batch,
                primaryOnly=args.original,partial=args.partial,reader=args.reader,panels=args.panels)
    print(counts,config,flush=True)
    device='cuda'
    n=int(train.sum())
    net=Ensemble(**CONFIG).to(device)
    columns={k:p.shape for k,p in net.state_dict().items()}
    assert columns==shapes()
    total=sum(t.numel() for t in net.state_dict().values())
    u=torch.tensor(x[train],device=device)
    y=torch.tensor(labels(meta[train]),device=device,dtype=torch.long)
    weights=torch.tensor(np.where(meta[train,2],.6,1.),dtype=torch.float32,device=device)
    net.normalize(u)
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,fused=True,weight_decay=.035)
    schedule=torch.optim.lr_scheduler.OneCycleLR(opt,args.lr,epochs=args.epochs,pct_start=.17,
                                               steps_per_epoch=(n+args.batch-1)//args.batch)
    history=[]
    selected=-1
    record=-1.e6
    for epoch in range(1,args.epochs+1):
        net.train()
        order=torch.stack([torch.randperm(n,device=device) for _ in range(CONFIG['replicas'])])
        cum=torch.zeros((),device=device)
        for use in order.split(args.batch,1):
            logits=net(u[use])
            loss=F.cross_entropy(logits.flatten(0,1),y[use].flatten(),reduction='none',
                                 label_smoothing=.013)
            value=(weights[use].flatten()*loss).mean()
            opt.zero_grad(set_to_none=True)
            value.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),2.)
            opt.step()
            schedule.step()
            cum+=value.detach()*use.shape[1]
        state={k:v.detach().cpu().half().contiguous() for k,v in net.state_dict().items()}
        metric=evaluate(x[hold],meta[hold],state)
        history.append(dict(epoch=epoch,train=round(float(cum/n),6),held=metric))
        if record<metric['score']:
            record=metric['score']
            selected=epoch
            save_file(state,str(folder/'proposed.safetensors'))
            (folder/'proposed.safetensors').replace(checkpoint)
        if epoch==1 or not epoch%5 or epoch==args.epochs:
            print(epoch,metric['ap'],metric['nll'],metric['top'].get('50'),selected,
                  round(time.monotonic()-t,2),flush=True)
    save(folder/'train.json',dict(kind='choice',config=CONFIG,parameters=total,training=config,
        history=history,selected=selected,score=record,counts=counts,weights=digest(checkpoint),
        registry=digest(registry),train=digest(Path(__file__)),seconds=round(time.monotonic()-t,2)))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('reader')
    p.add_argument('tag')
    p.add_argument('panels',nargs='+',choices=TRAINING)
    p.add_argument('--original',action='store_true')
    p.add_argument('--partial',action='store_true')
    p.add_argument('--epochs',type=int,default=60)
    p.add_argument('--lr',type=float,default=.004)
    p.add_argument('--batch',type=int,default=128)
    run(p.parse_args())

