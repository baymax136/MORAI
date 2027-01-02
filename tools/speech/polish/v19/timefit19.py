"""Train a multi-task gap detector on natural drafts and supplementary cuts.

Selection uses AP across all positions in native ASR drafts on held meeting
days. Neither the development comparisons nor synthetic omissions contribute
to the validation score. Check exact CPU inference on the FP16 export.
"""
from pathlib import Path
from collections import Counter,defaultdict
import argparse,math,time,sys,random
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import load,save,digest,fingerprint
from timebank19 import INPUTS,CATEGORIES,TRAIN,here,sources
from timehead19 import CONFIG,shapes,predict
from junctiontrain19 import evaluate


class Net(nn.Module):
    def __init__(self,cfg,p=.16):
        super().__init__()
        d=cfg['hidden']
        self.project=nn.Linear(cfg['features'],d)
        self.norm=nn.ModuleList()
        self.kernel=nn.ModuleList()
        for gap in cfg['dilations']:
            self.norm.append(nn.LayerNorm(d))
            self.kernel.append(nn.Conv1d(d,d*2,3,padding=gap,dilation=gap))
        self.risk=nn.Linear(d,cfg['outputs'])
        self.dropout=p

    def forward(self,f,mask):
        x=self.project(f)
        for norm,layer in zip(self.norm,self.kernel):
            y=norm(x)*mask[:,:,None]
            z=layer(y.transpose(1,2)).transpose(1,2)
            x=x+F.dropout(F.glu(z,dim=-1),self.dropout,self.training)
        return self.risk(x)


def examples(args):
    assert args.keys[0]==TRAIN[0] and len(set(args.keys))==len(args.keys)
    sources0={}
    tables=defaultdict(list)
    for key in args.keys:
        _,bank,path=here(args.work,key)
        meta=load(path)
        cfg=sources(args.work,args.parent,key)
        cfg['labels']=list(cfg['labels'])
        assert meta['config']==cfg and meta['hash']==digest(bank)
        sources0[key]=dict(hash=digest(path),counts=meta['counts'],config=cfg)
        a=np.memmap(bank,mode='r',dtype='<f2').reshape(-1,INPUTS+len(CATEGORIES))
        start=0
        for i,view,phase,n in meta['records']:
            obs=a[start:start+n]
            start+=n
            assert phase in ('train','validation')
            if phase=='validation':
                assert key==TRAIN[0] and view==0
            weight=args.augment if view<0 else (args.peer if view>0 else 1.)
            if weight:
                tables[phase].append((obs,weight))
        assert start==len(a)
    return sources0,tables


def groups(samples,step):
    # Shuffle within duration bands in every epoch. Keep the packed FP16
    # activations on the CPU. A batch only transfers the actual rows.
    table=defaultdict(list)
    for obs,w in samples:
        table[8*((len(obs)+7)//8)].append((obs,w))
    out=[]
    for n,items in sorted(table.items()):
        count=len(items)
        values=np.zeros((count,n,INPUTS+len(CATEGORIES)),'e')
        mask=np.zeros((count,n),'f')
        for i,(a,w)in enumerate(items):
            values[i,:len(a)]=a
            mask[i,:len(a)]=w
        out.append((torch.from_numpy(values),torch.from_numpy(mask)))
    return out


def batches(items,batch,rng=None):
    plan=[]
    for data,mask in items:
        idx=list(range(len(data)))
        if rng:rng.shuffle(idx)
        for s in range(0,len(idx),batch):
            plan.append((data,mask,idx[s:s+batch]))
    if rng:rng.shuffle(plan)
    for data,mask,idx in plan:
        ids=torch.tensor(idx)
        a=data.index_select(0,ids).cuda(non_blocking=True).float()
        wt=mask.index_select(0,ids).cuda(non_blocking=True)
        yield a[:,:,:INPUTS],a[:,:,INPUTS:],wt


@torch.inference_mode()
def metrics(net,state,held,cfg):
    results=[]
    for i,(x,y,w) in enumerate(held):
        mask=w>0.
        p=net(x,mask).sigmoid().cpu().numpy()
        if i==0:
            raw={k:z.cpu().float().numpy() for k,z in state.items()}
            for j in range(min(3,len(p))):
                n=int(mask[j].sum())
                result=predict(raw,x[j,:n].cpu().numpy(),cfg)
                assert np.max(np.abs(result-p[j,:n]))<.0003
        for j,n in enumerate(mask.sum(1).tolist()):
            results.append((p[j,:n],y[j,:n].cpu().numpy()))
    q,expected=map(np.vstack,zip(*results))
    report={k:evaluate(q[:,j],expected[:,j])for j,k in enumerate(CATEGORIES)}
    for tag,j in [('top',1),('best',4),('wordTurn',2)]:
        best=[(p[u,j],y[u,j],y[:,j].max(),y[max(0,u-1):u+2,j].max())
              for p,y in results for u in [int(np.argmax(p[:,j]))]]
        value,hit,exists,near=map(np.asarray,zip(*best))
        report[tag]=evaluate(value,hit)
        report[tag]['exists']=int(exists.sum())
        report[tag]['near']=evaluate(value,near)
    return report


def train(args):
    torch.manual_seed(args.seed)
    torch.set_num_threads(2)
    torch.backends.cudnn.allow_tf32=False
    torch.backends.cuda.matmul.allow_tf32=False
    torch.cuda.set_per_process_memory_fraction(.115)
    root=args.work/args.name
    root.mkdir(exist_ok=False)
    started=time.perf_counter()
    cfg=dict(CONFIG,hidden=args.channels)
    summary,items=examples(args)
    training=groups(items['train'],args.batch)
    held=list(batches(groups(items['validation'],96),96))
    n=sum(map(lambda z:len(z[0]),training))
    steps=sum(math.ceil(len(z[0])/args.batch)for z in training)
    save(root/'source.json',summary)
    model=Net(cfg,args.dropout).cuda()
    check=Net(cfg).cuda().eval()
    assert shapes(cfg)=={k:tuple(v.shape)for k,v in model.state_dict().items()}
    params=sum(v.numel() for v in model.parameters())
    opt=torch.optim.AdamW(model.parameters(),lr=args.lr,weight_decay=.035,fused=True)
    scheduler=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=args.lr,epochs=args.epochs,steps_per_epoch=steps,pct_start=.16)
    pos=torch.tensor([10.,62.,15.,18.,68.,65.,5.,17.,13.,13.],device='cuda')
    weight=torch.tensor([.55,1.2,.85,.58,.85,.85,.34,.55,.19,.6],device='cuda')
    scores=[]
    best=-1.
    path=root/'clock.safetensors'
    print('start',params,n,len(items['validation']),torch.cuda.get_device_name(),flush=True)
    for ep in range(1,args.epochs+1):
        model.train()
        total=torch.zeros((),device='cuda')
        for obs,y,w in batches(training,args.batch,random.Random(args.seed+ep)):
            size=len(obs)
            opt.zero_grad(set_to_none=True)
            base=obs[:,:,64:84]
            flip=torch.rand(size,device='cuda')<.5
            base[flip,:,1:17]=torch.cat((base[flip,:,9:17],base[flip,:,1:9]),2)
            drop=torch.rand(size,device='cuda')<.17
            base[drop]=0
            obs[drop,:,-2:]=0
            z=model(obs,w>0.)
            loss=F.binary_cross_entropy_with_logits(z,y,reduction='none',pos_weight=pos)
            loss=(loss*w[:,:,None]*weight).sum()/((w>0).sum()*weight.sum())
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),1.5)
            opt.step()
            scheduler.step()
            total+=loss.detach()*size
        state={k:v.detach().half().cpu().contiguous() for k,v in model.state_dict().items()}
        check.load_state_dict(state)
        report=metrics(check,state,held,cfg)
        score=sum(report[k]['ap']*v for k,v in (('multi',.27),('availableMulti',.15),('word',.16),
                 ('top',.1),('directMulti',.09),('first',.08),('wordTurn',.07),('clear',.08)))
        if not math.isfinite(score+float(total)):
            raise RuntimeError('Unstable detector')
        scores.append(dict(epoch=ep,score=score,loss=float(total)/n,valid=report))
        if score>best:
            best=score
            chosen=ep
            save_file(state,root/'next.safetensors')
            (root/'next.safetensors').replace(path)
        time0=round(time.perf_counter()-started,2)
        save(root/'train.json',dict(history=scores,score=best,selected=chosen,weights=digest(path),
            device=torch.cuda.get_device_name(),params=params,config=cfg,torch=torch.__version__,
            source=digest(root/'source.json'),training={k:v for k,v in vars(args).items()if k not in ('work','parent')},
            code={k:digest(Path(__file__).with_name(k+'.py'))for k in ('timehead19','timefit19','junctiontrain19')},
            seconds=time0,peakBytes=torch.cuda.max_memory_allocated()))
        print(ep,time0,round(score,5),chosen,[(k,round(report[k]['ap'],4),report[k]['cutoff']['100']['hits'])
                                              for k in ('multi','directMulti','word','top')],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Validation required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('keys',choices=TRAIN,nargs='+')
    p.add_argument('--epochs',default=18,type=int)
    p.add_argument('--batch',default=128,type=int)
    p.add_argument('--lr',default=.0019,type=float)
    p.add_argument('--channels',default=CONFIG['hidden'],type=int)
    p.add_argument('--augment',default=.29,type=float)
    p.add_argument('--peer',default=.72,type=float)
    p.add_argument('--seed',default=1902845,type=int)
    p.add_argument('--dropout',default=.21,type=float)
    train(p.parse_args())

