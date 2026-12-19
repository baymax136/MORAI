"""Train a 138,208-parameter spotter with imperfect anchor locations.

The only target in the objective is a word occurrence within a short
neighborhood. The held-out split is by meeting day. Validation selection
uses temporal AP, including every negative clip in the split.
"""
import argparse,time,random,math,sys
from pathlib import Path
from collections import Counter
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.numpy import save as encode
from field19 import save,digest,load,fingerprint
from frames19 import read_frames
from voicedata19 import locations,TRAIN,WORDS
from voicing19 import Voicing
from weights19 import TAPS


def examples(work,records,check=True,early=False):
    parts=[]
    for panel in TRAIN:
        root,tag=(work/panel,TRAIN[0])if panel=='extension'else(work,panel)
        if early:
            import earlyvoice19
            rows,lengths,path,_=earlyvoice19.check(work,panel,check)
        else:
            levels,pairs=read_frames(root,tag,check=check)
            assert tuple(levels)==TAPS
            path=root/'layers'/(tag+'.fp16')
            rows=[z for z,x in pairs]
            lengths=[len(x)for z,x in pairs]
        offsets=np.cumsum([0]+lengths).tolist()
        sets={'train':[],'validation':[]}
        for i,key,role,n,labels in records[panel]:
            assert key==rows[i]['sha256'] and lengths[i]==n
            sets[role].append((path,offsets[i],n,labels))
        parts.append(sets)
    return parts


def window(rows):
    # The full corpus exceeds available RAM on the reference workstation.
    # Load just a contiguous piece. Even a split with interleaved days must
    # not force us to retain an entire memmap between epochs.
    groups=[]
    for path,offset,n,y in rows:
        if not groups or offset+n-groups[-1][0][1]>52000:
            groups.append([])
        groups[-1].append((path,offset,n,y))
    ready=[]
    for items in groups:
        path,first,_,_=items[0]
        last=items[-1][1]+items[-1][2]
        with path.open('rb') as stream:
            stream.seek(first*10240)
            buffer=np.fromfile(stream,dtype='<f2',count=(last-first)*5120).reshape(last-first,5,1024)
        for _,start,n,target in items:
            ready.append((buffer[start-first:start-first+n],target))
    return ready


def batches(parts,role,rng,batch=56,block=560):
    groups=[]
    for source in parts:
        rows=source[role]
        for i in range(0,len(rows),block):
            groups.append(rows[i:i+block])
    if role=='train':
        rng.shuffle(groups)
    for rows in groups:
        chunk=window(rows)
        if role=='train':
            rng.shuffle(chunk)
        group=sorted(chunk,key=lambda z:len(z[0]))
        blocks=[group[i:i+batch]for i in range(0,len(group),batch)]
        if role=='train':
            rng.shuffle(blocks)
        for items in blocks:
            lengths=[len(x)for x,y in items]
            a=np.zeros((len(items),max(lengths),5,1024),dtype='<f2')
            for b,(x,y) in enumerate(items):
                a[b,:len(x)]=x
            values=torch.from_numpy(a).cuda()
            mask=torch.arange(a.shape[1],device='cuda')[None,:]<torch.tensor(lengths,device='cuda')[:,None]
            yield values,mask,[z[1]for z in items],lengths


def objective(scores,mask,labels,strength,focus):
    # Optional reweighting only affects positive terms from real first-draft omissions.
    # Positive log evidence is pooled rather than forcing the exact time
    # of a weak syllable. Never treat another occurrence as a negative.
    targets=[(b,*v[:3],v[4])for b,words in enumerate(labels)for v in words]
    negative=mask.unsqueeze(-1).expand_as(scores).clone()
    poscost=0.
    if targets:
        u,k,t,agree,miss=torch.tensor(targets,device='cuda').T
        offset=torch.arange(-5,6,device='cuda')[None,:]
        delta=offset.abs()
        length=torch.where(agree[:,None]==2,2,torch.where(agree[:,None]==1,3,5))
        idx=t[:,None]+offset
        valid=(idx>=0)&(idx<scores.shape[1])&(delta<=length)
        idx=idx.clamp(0,scores.shape[1]-1)
        valid=valid&mask[u[:,None],idx]
        negative[u[:,None],idx,k[:,None]]=False
        v=scores[u[:,None],idx,k[:,None]]
        prior=-.32*delta
        prior=prior.expand_as(v).masked_fill(~valid,-1.e4).log_softmax(1)
        z=.70*torch.logsumexp(v/.70+prior,dim=1)
        w=1+(strength-1)*miss
        poscost=((F.softplus(-z)*torch.sigmoid(-z).pow(focus)+.065*F.softplus(-v[:,5]))*w).sum()
    s=F.softplus(scores)*torch.sigmoid(scores).pow(focus)
    return (poscost+.28*(s*negative).sum())/(len(targets)+1)


def metrics(candidates,total,missing):
    # One detection can recover at most one reference occurrence.
    assigned=set()
    n=0
    recalled=0
    area=0.
    points={}
    for j,(score,matches) in enumerate(sorted(candidates,key=lambda p:-p[0]),1):
        hit=next(((key,drop)for key,drop in matches if key not in assigned),None)
        if hit is not None:
            k,drop=hit
            assigned.add(k)
            n+=1
            recalled+=drop
            area+=n/j
        for cutoff in (80,90,95,98,99):
            if 100*n>=cutoff*j:
                points[str(cutoff)]=dict(logit=round(score,5),count=j,ok=n,recalled=recalled)
    return dict(ap=round(area/max(1,total),7),n=total,missing=missing,at=points)


@torch.inference_mode()
def evaluate(net,parts,rng):
    net.eval()
    items=[]
    total=lost=offset=0
    for values,mask,labels,ns in batches(parts,'validation',rng):
        scores=net(values,mask).masked_fill(~mask[:,:,None],-1.e4)
        highest=F.max_pool1d(scores.transpose(1,2),7,1,3).transpose(1,2)
        keep=(scores==highest)&(scores>=-3.0)
        locations=keep.nonzero().cpu().tolist()
        peaking=scores[keep].cpu().tolist()
        for (b,t,k),s in zip(locations,peaking):
            choices=sorted((abs(t-pos),(offset+b,i),drop)
                for i,(word,pos,ok,num,drop)in enumerate(labels[b])if word==k and abs(t-pos)<=4)
            items.append((s,[(key,drop)for dt,key,drop in choices]))
        total+=sum(map(len,labels))
        lost+=sum(v[4]for line in labels for v in line)
        offset+=len(labels)
    return metrics(items,total,lost)


def train(work,parent,tag,seed=191705,epochs=18,peak=.003,strength=1.,focus=1.,early=False):
    assert tag.isalnum() and peak>0 and epochs>=2 and 0<strength<=6 and 0<=focus<=3
    dest=work/tag
    dest.mkdir(exist_ok=False)
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.35)
    torch.manual_seed(seed)
    torch.backends.cudnn.benchmark=False
    torch.backends.cudnn.deterministic=True
    rng=random.Random(seed)
    records,meta=locations(work,parent)
    data=examples(work,records,early=early)
    net=Voicing().cuda()
    opt=torch.optim.AdamW(net.parameters(),lr=peak,weight_decay=.012)
    steps=sum(math.ceil(len(x['train'])/56)for x in data)
    plan=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=peak,total_steps=epochs*steps,
                                        pct_start=.08,div_factor=10,final_div_factor=10)
    best=-1.
    history=[]
    file=dest/'voicing.safetensors'
    code={s:digest(Path(__file__).with_name(s+'.py')) for s in
          ('voicing19','voicelist19','voicedata19','voicefit19')}
    registry=meta['proof']['inputs']
    layers=list(TAPS)
    hashes={name:registry[name]['features']for name in TRAIN}
    if early:
        import earlyvoice19
        layers=list(earlyvoice19.EARLY)
        hashes={name:earlyvoice19.check(work,name,False)[3]for name in TRAIN}
        code['earlyvoice19']=digest(Path(earlyvoice19.__file__))
    info=dict(levels=layers,features=hashes,parameters=sum(v.numel() for v in net.parameters()),tag=tag,seed=seed,epochs=epochs,peak=peak,strength=strength,focus=focus,
              source=digest(work/'wordpath/registry.json'),counts=meta['totals'],code=code,
              selection='temporal AP, one-to-one, within four frames',history=history,
              system=[torch.__version__,torch.cuda.get_device_name()])
    print('training',tag,info['counts'],steps,flush=True)
    start=time.monotonic()
    for e in range(1,epochs+1):
        net.train()
        num=0
        total=torch.zeros((),device='cuda')
        for x,mask,y,lengths in batches(data,'train',rng):
            opt.zero_grad(set_to_none=True)
            loss=objective(net(x,mask),mask,y,strength,focus)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),5.)
            opt.step()
            plan.step()
            num+=1
            total+=loss.detach()
        assert num==steps and math.isfinite(total.item())
        frozen=Voicing().cuda()
        weights={k:v.half()for k,v in net.state_dict().items()}
        frozen.load_state_dict(weights,strict=True)
        scores=evaluate(frozen,data,rng)
        row=dict(epoch=e,loss=round(total.item()/steps,7),**scores)
        history.append(row)
        if scores['ap']>best:
            best=scores['ap']
            file.write_bytes(encode({k:v.cpu().numpy()for k,v in weights.items()}))
            info.update(selected=e,weights=digest(file),best=best)
        save(dest/'train.json',info)
        print(e,row['loss'],best,scores['ap'],scores['at'].get('98'),int(time.monotonic()-start),flush=True)
    info.update(complete=True,seconds=round(time.monotonic()-start,1),
                maxMemory=torch.cuda.max_memory_reserved())
    save(dest/'train.json',info)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('tag')
    p.add_argument('--seed',type=int,default=191705)
    p.add_argument('--epochs',type=int,default=18)
    p.add_argument('--peak',type=float,default=.003)
    p.add_argument('--strength',type=float,default=1.)
    p.add_argument('--early',action='store_true')
    p.add_argument('--focus',type=float,default=1.)
    train(**vars(p.parse_args()))

