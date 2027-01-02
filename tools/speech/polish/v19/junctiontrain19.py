"""Learn boundary localization. Select the fp16 snapshot on other meeting days."""
from pathlib import Path
import argparse,math,time,random
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from field19 import save,digest,load
from junctiondata19 import samples
from sequences19 import CONFIG,predict,shapes
from safetensors.torch import save_file


class Network(nn.Module):
    def __init__(self,p=.15):
        super().__init__()
        d=CONFIG['hidden']
        self.project=nn.Linear(CONFIG['features'],d)
        self.norm=nn.ModuleList()
        self.kernel=nn.ModuleList()
        for gap in CONFIG['dilations']:
            self.norm.append(nn.LayerNorm(d))
            self.kernel.append(nn.Conv1d(d,d*2,3,padding=gap,dilation=gap))
        self.risk=nn.Linear(d,CONFIG['outputs'])
        self.prob=p

    def forward(self,features,mask):
        x=self.project(features)
        for norm,layer in zip(self.norm,self.kernel):
            y=norm(x)*mask[:,:,None]
            z=layer(y.transpose(1,2)).transpose(1,2)
            x=x+F.dropout(F.glu(z,dim=-1),self.prob,self.training)
        return self.risk(x)


def tensor(rows):
    def make(k):
        return nn.utils.rnn.pad_sequence([torch.from_numpy(v[k]) for v in rows],batch_first=True).cuda()
    n=torch.tensor([len(v[0]) for v in rows],device='cuda')
    return make(0),make(1),torch.arange(int(n.max()),device='cuda')[None,:]<n[:,None]


def batches(rows,batch,rng=None):
    items=sorted(rows,key=lambda v:len(v[0])+(rng.randrange(9) if rng else 0))
    groups=[]
    # Keep the short utterances together for memory and compute efficiency.
    for k in range(0,len(items),batch):
        group=items[k:k+batch]
        groups.append(group)
    if rng:
        rng.shuffle(groups)
    return groups


def evaluate(values,labels):
    order=np.argsort(-values,kind='stable')
    positives=labels[order]
    sums=np.cumsum(positives)
    expected=int(labels.sum())
    prec=sums/np.arange(1,len(labels)+1)
    f1=2*sums/(expected+np.arange(1,len(labels)+1))
    return dict(ap=round(float((prec*positives).sum()/max(expected,1)),7),
                total=len(labels),positive=expected,f1=round(float(max(f1)),6),
                cutoff={str(k):dict(threshold=round(float(values[order[k-1]]),6),hits=int(sums[k-1]))
                        for k in (5,10,25,50,100,200,400,800) if k<=len(labels)})


@torch.inference_mode()
def validate(net,groups,params):
    all_rows=[[],[]]
    for j,(x,y,mask) in enumerate(groups):
        for i in range(2):
            data=x.clone()
            if not i:
                data[:,:,64:]=0
            p=net(data,mask).sigmoid().cpu().numpy()
            if not j:
                raw={k:t.cpu().numpy().astype('f') for k,t in params.items()}
                n=int(mask[0].sum())
                check=predict(raw,data[0,:n].cpu().numpy())
                assert np.max(np.abs(check-p[0,:n]))<.0002
            target=y.cpu().numpy()
            for k,n in enumerate(mask.sum(1).tolist()):
                all_rows[i].append((p[k,:n],target[k,:n]))
    report={}
    for name,rows in zip(('first','review'),all_rows):
        proba,truth=map(np.vstack,zip(*rows))
        runs={tag:evaluate(proba[:,k],truth[:,k]) for k,tag in
              enumerate(('any','gap','mismatch','recoverable'))}
        top=[(q[u,1],y[u,1],y[:,1].max(),y[max(0,u-1):u+2,1].max())
             for q,y in rows for u in [int(np.argmax(q[:,1]))]]
        score,hit,exists,near=map(np.asarray,zip(*top))
        runs['center']=evaluate(score,hit)
        runs['center']['all']=int(exists.sum())
        runs['near']=evaluate(score,near)
        report[name]=runs
    return report


def train(args):
    assert __debug__ and torch.cuda.is_available()
    torch.manual_seed(args.seed)
    torch.set_num_threads(2)
    start=time.monotonic()
    root=args.work/args.tag
    root.mkdir(parents=True,exist_ok=True)
    weights=root/'junction.safetensors'
    if weights.exists():
        raise FileExistsError(weights)
    meta,sets=samples(args.work)
    reg=root/'registry.json'
    save(reg,dict(days=meta['days'],counts=meta['counts'],source=digest(args.work/'junction/data.json'),
                  trace=meta['sources'],implementation=[digest(Path(__file__)),
                          digest(Path(__file__).with_name('sequences19.py'))],
                  trainPCM={s:sorted(set(z[-1] for z in part)) for s,part in sets.items()}))
    tr=sets['train']
    tests=[tensor(v) for v in batches(sets['validation'],128)]
    cfg={k:v for k,v in vars(args).items() if k not in ('work','tag')}
    model=Network(args.dropout).cuda()
    check=Network().cuda().eval()
    assert shapes()=={k:tuple(v.shape) for k,v in model.state_dict().items()}
    count=sum(p.numel() for p in model.parameters())
    opt=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.035)
    scheduler=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=args.lr,epochs=args.epochs,
                                      steps_per_epoch=math.ceil(len(tr)/args.batch),pct_start=.15)
    def here(z):
        return torch.tensor(z,device='cuda')
    pos=here([8.,args.weight,6.,99.])
    scale=here([.72,1.55,.52,.35])
    logs=[]
    high=-1.
    chosen=None
    for epoch in range(1,args.epochs+1):
        total=torch.zeros((),device='cuda')
        model.train()
        for items in batches(tr,args.batch,random.Random(args.seed+epoch)):
            observations,label,mask=tensor(items)
            size=len(items)
            base=observations[:,:,64:]
            base[torch.rand(size,device='cuda')<args.initial]=0
            flip=torch.rand(size,device='cuda')<.5
            base[flip,:,1:17]=torch.cat((base[flip,:,9:17],base[flip,:,1:9]),dim=2)
            opt.zero_grad(set_to_none=True)
            logits=model(observations,mask)
            loss=F.binary_cross_entropy_with_logits(logits,label,reduction='none',pos_weight=pos)
            loss=(loss*scale*mask[:,:,None]).sum()/(mask.sum()*scale.sum())
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),1.5)
            opt.step()
            scheduler.step()
            total+=loss.detach()*size
        blob={k:v.detach().half().cpu().contiguous() for k,v in model.state_dict().items()}
        check.load_state_dict(blob)
        scores=validate(check,tests,blob)
        def merit(r):
            z=scores[r]
            return .65*z['gap']['ap']+.20*z['any']['ap']+.15*z['mismatch']['ap']
        metric=.45*merit('first')+.55*merit('review')
        if metric>high:
            chosen=epoch
            high=metric
            save_file(blob,str(root/'candidate.safetensors'))
            (root/'candidate.safetensors').replace(weights)
        logs.append(dict(epoch=epoch,score=metric,held=scores,loss=float(total)/len(tr)))
        save(root/'train.json',dict(kind='junction',config=CONFIG,parameters=count,training=cfg,
            weights=digest(weights),score=high,selected=chosen,registry=digest(reg),history=logs,
            source=digest(args.work/'junction/data.json'),seconds=round(time.monotonic()-start,3)))
        print(epoch,round(time.monotonic()-start,2),round(metric,4),'chosen',chosen,
              [(r,round(scores[r]['gap']['ap'],4),scores[r]['gap']['cutoff']['100'],
              scores[r]['center']['positive']) for r in scores],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('tag')
    p.add_argument('--epochs',type=int,default=18)
    p.add_argument('--seed',type=int,default=190839)
    p.add_argument('--batch',type=int,default=112)
    p.add_argument('--initial',type=float,default=.50)
    p.add_argument('--dropout',type=float,default=.21)
    p.add_argument('--weight',type=float,default=41.)
    p.add_argument('--lr',type=float,default=.0026)
    train(p.parse_args())

