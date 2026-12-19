"""Learn to rank *what* to verify separately from *where* to listen."""
from pathlib import Path
import argparse,sys,time,math,random
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import save_file
import numpy as np
from field19 import digest,save,load
from timechoice19 import score_shapes,estimate
from timedata19 import expected,files,TRAIN,LABELS
from junctiontrain19 import evaluate

CONFIG=dict(features=282,hidden=96,layer=48,outputs=len(LABELS))


class Rank(nn.Module):
    def __init__(self,p):
        super().__init__()
        self.a=nn.Linear(CONFIG['features'],CONFIG['hidden'])
        self.b=nn.Linear(CONFIG['hidden'],CONFIG['layer'])
        self.out=nn.Linear(CONFIG['layer'],len(LABELS))
        self.p=p

    def forward(self,x):
        x=F.dropout(F.silu(self.a(x)),self.p,self.training)
        x=F.dropout(F.silu(self.b(x)),self.p,self.training)
        return self.out(x)


def data(args,root):
    tr=[]
    valid=[]
    sources={}
    for key in args.keys:
        path,meta=files(args.work,key)
        doc=load(meta)
        assert doc['config']==expected(args.work,args.parent,key) and doc['hash']==digest(path)
        assert doc['features']==CONFIG['features']
        sources[key]=dict(counts=doc['counts'],hash=digest(meta),config=doc['config'])
        bank=np.memmap(path,mode='r',dtype='<f2').reshape(-1,doc['features']+len(LABELS))
        i=0
        for phase,index,view,size in doc['records']:
            seq=bank[i:i+size]
            i+=size
            if phase=='validation':
                assert key==TRAIN[0] and view==0
                valid.append(seq)
            else:
                assert phase=='train'
                wt=args.augment if view<0 else 1. if not view else args.peer
                if wt:tr.append((seq,wt))
        assert i==len(bank)
    save(root/'source.json',sources)
    z=np.vstack([x for x,w in tr])
    t=np.vstack(valid)
    w=np.repeat([g for s,g in tr],[len(s)for s,g in tr]).astype('f')
    return torch.from_numpy(z).cuda(),torch.from_numpy(w).cuda(),torch.from_numpy(t.astype('f')).cuda()


@torch.inference_mode()
def validate(check,blob,held):
    y=held[:,-len(LABELS):].cpu().numpy()
    x=held[:,:-len(LABELS)]
    q=check(x).sigmoid().cpu().numpy()
    probe=estimate({k:v.float().numpy()for k,v in blob.items()},x.cpu().numpy())
    assert np.max(abs(probe-q))<.00005
    mask=x[:,219].bool().cpu().numpy()
    results={k:evaluate(q[:,j],y[:,j])for j,k in enumerate(LABELS)}
    results['long']=evaluate(q[mask,0],y[mask,0])
    return results


def train(args):
    torch.cuda.set_per_process_memory_fraction(.115)
    torch.manual_seed(args.seed)
    torch.set_num_threads(2)
    torch.backends.cuda.matmul.allow_tf32=False
    root=args.work/args.name
    root.mkdir(exist_ok=False)
    path=root/'score.safetensors'
    started=time.monotonic()
    tr,w,held=data(args,root)
    model=Rank(args.dropout).cuda()
    check=Rank(0).cuda().eval()
    assert score_shapes(CONFIG)=={k:tuple(v.shape)for k,v in model.state_dict().items()}
    params=sum(v.numel()for v in model.parameters())
    opt=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.06,fused=True)
    steps=math.ceil(len(tr)/args.batch)
    schedule=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=args.lr,epochs=args.epochs,steps_per_epoch=steps,pct_start=.14)
    pos=torch.tensor([18.,88.,12.,31.,15.,7.,18.],device='cuda')
    weights=torch.tensor([1.,1.1,.56,.67,.7,.25,.39],device='cuda')
    records=[]
    high=-1.
    print('begin',params,len(tr),len(held),torch.cuda.get_device_name(),flush=True)
    for ep in range(1,args.epochs+1):
        total=torch.zeros((),device='cuda')
        model.train()
        for ids in torch.randperm(len(tr),device='cuda').split(args.batch):
            obs=tr.index_select(0,ids).float()
            x,y=obs[:,:-len(LABELS)],obs[:,-len(LABELS):]
            active=w.index_select(0,ids)
            flip=torch.rand(len(x),device='cuda')<.5
            x[flip,65:81]=torch.cat([x[flip,73:81],x[flip,65:73]],1)
            m=torch.rand(len(x),device='cuda')<.12
            x[m,64:84]=0
            x[m,216:218]=0
            x[m,228]=0
            opt.zero_grad(set_to_none=True)
            pred=model(x)
            term=F.binary_cross_entropy_with_logits(pred,y,reduction='none',pos_weight=pos)
            loss=(term*weights*active[:,None]).sum()/(len(x)*weights.sum())
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),2.)
            opt.step()
            schedule.step()
            total+=loss.detach()*len(x)
        blob={k:v.detach().half().cpu().contiguous()for k,v in model.state_dict().items()}
        check.load_state_dict(blob)
        report=validate(check,blob,held)
        score=sum(report[k]['ap']*v for k,v in (('strict',.30),('long',.16),('multi',.13),('whole',.12),
                  ('head',.12),('sound',.09),('solo',.08)))
        assert math.isfinite(score+float(total))
        if score>high:
            high=score
            chosen=ep
            save_file(blob,root/'pending.safetensors')
            (root/'pending.safetensors').replace(path)
        records.append(dict(epoch=ep,score=score,valid=report,loss=float(total)/len(tr)))
        time0=round(time.monotonic()-started,2)
        save(root/'train.json',dict(history=records,selected=chosen,score=high,weights=digest(path),
             config=CONFIG,params=params,seconds=time0,device=torch.cuda.get_device_name(),torch=torch.__version__,
             source=digest(root/'source.json'),code={k:digest(Path(__file__).with_name(k+'.py'))
                for k in ('timescore19','timechoice19','junctiontrain19')},
             training={k:v for k,v in vars(args).items()if k not in ('work','parent')},
             peakBytes=torch.cuda.max_memory_allocated()))
        print(ep,time0,round(score,5),chosen,[(k,round(report[k]['ap'],4),report[k]['cutoff']['50']['hits'])
                 for k in ('strict','multi','long','solo')],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('keys',choices=TRAIN,nargs='+')
    p.add_argument('--epochs',type=int,default=26)
    p.add_argument('--lr',type=float,default=.0027)
    p.add_argument('--dropout',type=float,default=.18)
    p.add_argument('--augment',type=float,default=.22)
    p.add_argument('--peer',type=float,default=.68)
    p.add_argument('--seed',type=int,default=1902811)
    p.add_argument('--batch',type=int,default=4096)
    train(p.parse_args())

