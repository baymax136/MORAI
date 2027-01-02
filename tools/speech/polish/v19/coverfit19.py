"""Fit a residual speech detector on isolated training sessions.

Each example is an unmarked draft, not a nominated location. Validate
against every position on all available original, single-pass drafts on
unseen training dates. Recheck the portable FP16->NumPy path each epoch.
"""
from pathlib import Path
from collections import defaultdict
import argparse,time,math,random
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import digest,save,load
from timefit19 import Net,metrics
from timehead19 import shapes
from timebank19 import CATEGORIES,TRAIN,INPUTS
from coverage19 import CONFIG

WIDTH=CONFIG['features']
SCRIPTS=('coverfit19','coverbank19','coverage19','postbank19','timefit19','timehead19','junctiontrain19')


def records(source,keys,augment,peer):
    if keys[0]!=TRAIN[0]or len(keys)!=len(set(keys)):raise ValueError('Unverified split')
    sets=defaultdict(lambda:defaultdict(list))
    proof={}
    for key in keys:
        assert key in TRAIN
        dest=source/(key+'.f16')
        meta=load(dest.with_suffix('.json'))
        identity=meta['proof']
        assert digest(dest)==meta['hash'] and identity['key']==key
        assert identity['shapes']==CONFIG and identity['script']==digest(Path(__file__).with_name('coverbank19.py'))
        assert identity['extractor']==digest(Path(__file__).with_name('coverage19.py'))
        proof[key]=dict(data=digest(dest.with_suffix('.json')),source=identity,counts=meta['counts'])
        packed=np.memmap(dest,mode='r',dtype='<f2').reshape(-1,WIDTH+len(CATEGORIES))
        row=0
        for j,view,phase,n in meta['records']:
            obs=packed[row:row+n]
            row+=n
            weight=1. if not view else augment if view<0 else peer
            assert phase in ('train','validation') and 1<=n<=101
            if phase=='validation':
                assert key==TRAIN[0]and not view and weight==1.
            if weight:sets[phase][8*((n+7)//8)].append((obs,weight))
        assert row==len(packed)
    return sets,proof


def group(sets):
    tables=[]
    for width,items in sorted(sets.items()):
        z=np.zeros((len(items),width,WIDTH+len(CATEGORIES)),'e')
        mask=np.zeros((len(items),width),'f')
        for i,(data,v)in enumerate(items):
            z[i,:len(data)]=data
            mask[i,:len(data)]=v
        tables.append((torch.from_numpy(z),torch.from_numpy(mask)))
    return tables


def batches(tables,size,seed=None):
    rng=random.Random(seed)
    plan=[]
    for z,mask in tables:
        ids=list(range(len(z)))
        if seed is not None:rng.shuffle(ids)
        for i in range(0,len(z),size):plan.append((z,mask,ids[i:i+size]))
    if seed is not None:rng.shuffle(plan)
    for z,mask,idx in plan:
        choose=torch.tensor(idx)
        rows=z.index_select(0,choose).cuda(non_blocking=True).float()
        yield rows[:,:,:WIDTH],rows[:,:,WIDTH:],mask.index_select(0,choose).cuda(non_blocking=True)


def objective(logits,y,w,positive,scale,compete):
    loss=F.binary_cross_entropy_with_logits(logits,y,reduction='none',pos_weight=positive)
    denominator=(w>0).sum()*scale.sum()
    val=(loss*w[:,:,None]*scale).sum()/denominator
    if not compete:return val
    # Rank candidate boundaries against one another, with a no-omission
    # outcome for an intact recording. Multiple true positions share weight.
    scores=logits[:,:,1].masked_fill(w<=0,-1e4)
    labels=y[:,:,1]
    empty=labels.sum(1,keepdim=True).eq(0).float()
    targets=torch.cat((labels,empty),1)
    logp=F.log_softmax(torch.cat((scores,torch.zeros_like(empty)),1),1)
    rank=(-logp*targets).sum(1)/targets.sum(1)
    return val+compete*(rank*w[:,0]*(1.-.88*empty[:,0])).mean()


def train(args):
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.15)
    torch.manual_seed(args.seed)
    torch.backends.cudnn.allow_tf32=False
    torch.backends.cuda.matmul.allow_tf32=False
    start=time.perf_counter()
    root=args.work/args.name
    if root.exists():raise FileExistsError(root)
    data,summary=records(args.work/args.source,args.keys,args.augment,args.peer)
    root.mkdir()
    save(root/'sources.json',summary)
    train=group(data['train'])
    valid=list(batches(group(data['validation']),96))
    num=sum(len(z)for z,_ in train)
    steps=sum(math.ceil(len(z)/args.batch)for z,_ in train)
    cfg=dict(CONFIG,hidden=args.channels)
    net=Net(cfg,args.dropout).cuda()
    test=Net(cfg).cuda().eval()
    params=sum(p.numel()for p in net.parameters())
    assert params<=113000 and shapes(cfg)=={k:tuple(v.shape)for k,v in net.state_dict().items()}
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,weight_decay=.037,fused=True)
    rise=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=args.lr,epochs=args.epochs,steps_per_epoch=steps,pct_start=.135)
    pos=torch.tensor([9.,55.,14.,18.,46.,55.,5.,16.,13.,12.],device='cuda')
    scale=torch.tensor([.58,1.65,.75,.47,.85,.85,.56,.65,.3,.55],device='cuda')
    print('train',num,params,torch.cuda.get_device_name(),flush=True)
    results=[];best=-1.
    file=root/'coverage.safetensors'
    code={k:digest(Path(__file__).with_name(k+'.py'))for k in SCRIPTS}
    for ep in range(1,args.epochs+1):
        net.train()
        total=torch.zeros((),device='cuda')
        for x,y,w in batches(train,args.batch,args.seed+ep):
            opt.zero_grad(set_to_none=True)
            # Mask both auxiliary ASR views together for some samples.
            # Deployment can request a single original decode.
            peer=x[:,:,64:84]
            n=len(x)
            flip=torch.rand(n,device='cuda')<.5
            peer[flip,:,1:17]=torch.cat((peer[flip,:,9:17],peer[flip,:,1:9]),2)
            missing=torch.rand(n,device='cuda')<args.blind
            peer[missing]=0
            x[missing,:,INPUTS-2:INPUTS]=0
            # Randomly blank a complete posterior channel during training,
            # leaving the original clock features intact.
            if args.mix:
                change=torch.rand(n,3,device='cuda')<args.mix
                x[:,:,INPUTS:].view(n,x.size(1),3,-1).masked_fill_(change[:,None,:,None],0.)
            z=net(x,w>0)
            cost=objective(z,y,w,pos,scale,args.compete)
            cost.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),1.3)
            opt.step()
            rise.step()
            total+=cost.detach()*n
        state={k:v.detach().half().contiguous().cpu()for k,v in net.state_dict().items()}
        test.load_state_dict(state)
        report=metrics(test,state,valid,cfg)
        score=sum(report[k]['ap']*v for k,v in (('multi',.38),('top',.18),('availableMulti',.12),
                                                ('directMulti',.1),('word',.08),('first',.07),('clear',.07)))
        if not math.isfinite(score+float(total)):raise RuntimeError('Nonfinite objective')
        results.append(dict(epoch=ep,score=score,loss=float(total)/num,valid=report))
        if score>best:
            best=score
            chosen=ep
            save_file(state,root/'best.safetensors')
            (root/'best.safetensors').replace(file)
        elapsed=round(time.perf_counter()-start,2)
        save(root/'train.json',dict(history=results,score=best,selected=chosen,weights=digest(file),
            device=torch.cuda.get_device_name(),params=params,config=cfg,torch=str(torch.__version__),
            source=digest(root/'sources.json'),training={k:v for k,v in vars(args).items()if k!='work'},
            code=code,seconds=elapsed,peakBytes=torch.cuda.max_memory_allocated()))
        print(ep,elapsed,round(score,6),chosen,[(k,round(report[k]['ap'],4),report[k]['cutoff']['100']['hits'])
                                      for k in ('multi','top','word','any')],flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('source')
    p.add_argument('name')
    p.add_argument('keys',choices=TRAIN,nargs='+')
    p.add_argument('--channels',type=int,default=48)
    p.add_argument('--dropout',type=float,default=.2)
    p.add_argument('--mix',type=float,default=.06)
    p.add_argument('--augment',type=float,default=.26)
    p.add_argument('--peer',type=float,default=.85)
    p.add_argument('--blind',type=float,default=.28)
    p.add_argument('--compete',type=float,default=.0)
    p.add_argument('--batch',type=int,default=112)
    p.add_argument('--epochs',type=int,default=22)
    p.add_argument('--seed',type=int,default=1904216)
    p.add_argument('--lr',type=float,default=.00175)
    train(p.parse_args())
