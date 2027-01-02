"""Train the additional acoustic proofreader on the RTX. Device-local CTC only.

Assignments are inherited from the original partitions. The selection score
uses only held training days. Neither benchmark references nor raw ASR
alternatives are available to the network.
"""
from pathlib import Path
from collections import Counter
from time import monotonic
import argparse,math,random
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import save_file,load_file
from field19 import digest,load,save,fingerprint
from score17 import align,exact_span
from train_ctc19 import codes
from orthography19 import Spelling
from spellsource19 import build

SEED=1919329


def groups(rows,rng,capacity):
    """Shuffle runs of adjacent files before length bucketing. Bound all padded batches."""
    if rng:
        starts=list(range(0,len(rows),256))
        rng.shuffle(starts)
        blocks=[rows[j:j+256]for j in starts]
    else:
        blocks=[rows]
    for j in range(0,len(blocks),16):
        group=[v for part in blocks[j:j+16]for v in part]
        if rng:
            rng.shuffle(group)
        group.sort(key=lambda z:len(z.data)//(10 if rng else 1))
        packed=[]
        part=[]
        longest=0
        for z in group:
            length=len(z.data)
            if part and (len(part)>=64 or (len(part)+1)*max(longest,length)>capacity):
                packed.append(part)
                longest=0
                part=[]
            part.append(z)
            longest=max(longest,length)
        if part:
            packed.append(part)
        if rng:
            rng.shuffle(packed)
        yield from packed


def prepare(items):
    frame=[len(z.data) for z in items]
    toks=[len(z.ref) for z in items]
    b=len(frame)
    x=np.zeros((b,max(frame),5,1024),'<f2')
    y=np.zeros((b,max(toks)),np.int64)
    p=np.zeros_like(y)
    for i,z in enumerate(items):
        x[i,:frame[i]]=z.data
        y[i,:toks[i]]=z.chars
        p[i,:toks[i]]=z.phones
    mask=np.arange(max(frame))[None,:]<np.asarray(frame)[:,None]
    return (*(torch.from_numpy(v).cuda(non_blocking=True)for v in (x,y,p,mask)),frame,toks)


def loss_for(logits,target,lens,sizes):
    x=logits.log_softmax(-1).transpose(0,1)
    return F.ctc_loss(x,target,lens,sizes,reduction='none',zero_infinity=False)


def forward(net,items,gain=1.,aux=.33):
    x,y,p,mask,lens,sizes=prepare(items)
    with torch.autocast('cuda',dtype=torch.bfloat16):
        char,phone=net(x,mask)
    loss=loss_for(char,y,lens,sizes)+aux*loss_for(phone,p,lens,sizes)
    weights=[((gain if z.bonus else 1.)/s)for z,s in zip(items,sizes)]
    scale=torch.tensor(weights,device='cuda')
    return (loss*scale).mean(),char,phone,lens


@torch.inference_mode()
def validate(net,items,capacity):
    net.eval()
    cnt=Counter()
    for part in groups(items,None,capacity):
        cost,u,z,t=forward(net,part)
        cnt['loss']+=float(cost)*len(t)
        for obs,length,a,b in zip(part,t,u.argmax(-1).cpu().tolist(),z.argmax(-1).cpu().tolist()):
            ch=tuple(codes(a[:length]))
            ph=tuple(codes(b[:length]))
            reference=tuple(q if q!=1 else -1 for q in obs.chars)
            ce,cmap,ex=align(reference,ch)
            pe,pmap,_=align(tuple(obs.phones),ph)
            cnt.update(n=1,total=len(reference),errors=ce,per=pe,exact=int(ce==0),
                       deleted=cmap.count(-1),inserted=sum(ex),unknown=reference.count(-1))
            for lo,hi in obs.gaps:
                cnt.update(gaps=1,width=hi-lo,chars=sum(k>=0 for k in cmap[lo:hi]),
                           syllables=sum(k>=0 for k in pmap[lo:hi]),recalled=int(exact_span(cmap,lo,hi)),
                           heard=int(exact_span(pmap,lo,hi)))
    assert cnt['n']==len(items)
    cnt['loss']=round(cnt['loss']/cnt['n'],6)
    cnt['cer']=round(cnt['errors']/cnt['total'],6)
    cnt['per']=round(cnt['per']/cnt['total'],6)
    return dict(cnt)


def train(a):
    torch.manual_seed(a.seed)
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(a.memory)
    rng=random.Random(a.seed)
    train,val,chars,proof=build(a.work,a.parent,a.nchars)
    root=a.work/a.name
    root.mkdir(exist_ok=True)
    checkpoint=root/'spelling.safetensors'
    if checkpoint.exists() or (root/'train.json').exists():
        raise FileExistsError(root)
    arch=dict(nchars=len(chars),width=a.width,neck=a.neck,levels=5,depth=a.depth)
    net=Spelling(**arch).cuda()
    if a.initial:
        prev=load(a.initial.parent/'train.json')
        assert prev['proof']==proof and prev['arch']==arch and digest(a.initial)==prev['weights']
        net.load_state_dict(load_file(a.initial),strict=True)
    opt=torch.optim.AdamW(net.parameters(),lr=a.lr,weight_decay=.03,fused=True)
    params=sum(p.numel() for p in net.parameters())
    print('network',params,arch,torch.cuda.get_device_name(),flush=True)
    assert params*2+len(chars.encode())+512<5200000
    start=monotonic()
    best=math.inf
    metrics=[]
    for epoch in range(1,a.epochs+1):
        net.train()
        total=torch.zeros((),device='cuda')
        n=0
        for j,items in enumerate(groups(train,rng,a.capacity)):
            ratio=(epoch-1+n/len(train))/a.epochs
            warm=min(1.,.08+(epoch-1+n/len(train))*2.4)
            opt.param_groups[0]['lr']=a.lr*warm*(.08+.46*(1+math.cos(math.pi*ratio)))
            opt.zero_grad(set_to_none=True)
            loss,*_=forward(net,items,a.bonus,a.aux)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),2.5)
            opt.step()
            n+=len(items)
            total+=loss.detach()*len(items)
            if (epoch==1 and j in (4,80,256,600,1200))or j%1200==1199:
                print('train',epoch,j+1,n,round(float(total)/n,5),torch.cuda.max_memory_allocated(),
                      round(monotonic()-start,1),flush=True)
        assert n==len(train)
        stats=validate(net,val,a.capacity)
        if not math.isfinite(stats['loss']) or not torch.isfinite(total):
            raise RuntimeError('Nonfinite CTC')
        score=stats['cer']+.20*stats['per']+.01*stats['loss']-.025*stats['chars']/max(1,stats['width'])
        metrics.append(dict(epoch=epoch,train=round(float(total)/n,6),score=round(score,9),**stats))
        if score<best:
            best=score
            selected=epoch
            result={k:v.detach().cpu().half().contiguous() for k,v in net.state_dict().items()}
            pending=checkpoint.with_suffix('.pending')
            save_file(result,pending)
            pending.replace(checkpoint)
        print('epoch',epoch,metrics[-1],selected,round(monotonic()-start,2),flush=True)
        save(root/'train.json',dict(proof=proof,arch=arch,seed=a.seed,epochs=a.epochs,lr=a.lr,bonus=a.bonus,
              capacity=a.capacity,aux=a.aux,selected=selected,metrics=metrics,vocab=chars,params=params,
              weights=digest(checkpoint),initial=digest(a.initial) if a.initial else None,
              scripts={k:digest(Path(__file__).with_name(k+'.py'))for k in ('spellfit19','orthography19','spellsource19')},
              seconds=round(monotonic()-start,2),peak=torch.cuda.max_memory_allocated(),
              gpu=torch.cuda.get_device_name(),torch=torch.__version__))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    for name,default in [('nchars',2304),('width',416),('depth',3),('neck',176),
                         ('epochs',16),('capacity',2580),('seed',SEED)]:
        p.add_argument('--'+name,type=int,default=default)
    for name,default in [('lr',.0028),('bonus',1.6),('memory',.11),('aux',.33)]:
        p.add_argument('--'+name,type=float,default=default)
    p.add_argument('--initial',type=Path)
    train(p.parse_args())

