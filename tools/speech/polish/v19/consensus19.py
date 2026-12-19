"""Mine actual CTC omissions using simultaneous speech from training microphones.

The other channel supplies a training-time reliability check, never a
transcription or a feature at deployment. The reader must beat its own
shorter path on weak recordings without learning a generic insertion bias.
"""
from collections import Counter
import numpy as np
import torch
from torch.nn import functional as F
from score17 import align,omissions,exact_span
from train_ctc19 import batches,codes
from margin19 import rival


@torch.inference_mode()
def inspect(model,pool):
    result={}
    for x,_,t,_,rows in batches(pool,56):
        hypotheses=model(x).argmax(-1).cpu().tolist()
        for row,path,n in zip(rows,hypotheses,t):
            ref=row[1]
            hyp=codes(path[:n])
            delta,mapping,extra=align(tuple(ref),tuple(hyp))
            result[id(row[0])]=(delta,mapping,extra,hyp)
    return result


def rival_or_none(ref,now,other):
    """Prefer a natural contiguous omission when the other channel confirms it."""
    err,idx,extra,hyp=now
    alt,ia,_,_=other
    if not ref or len(ref)<4:
        return
    if max(err,alt)>max(6,len(ref)*.5):
        return (None,0,.25)
    if not err:
        return
    # Compete only the local interval. Keep the teacher's remaining errors
    # out of both the positive and the hard negative.
    missing=[(b-a,a,b) for a,b in omissions(idx) if b-a<=7 and exact_span(ia,a,b)]
    if missing:
        width,a,b=max(missing)
        return (ref[:a]+ref[b:],width,1.6)
    single=[i for i,x in enumerate(idx) if x==-1 and ia[i]>=0]
    if single:
        a=single[len(single)//2]
        return (ref[:a]+ref[a+1:],1,1.27)
    # Repeated / spurious syllables need their own counterexample.
    if err==sum(extra) and 1<=err<=5 and not alt:
        return (hyp,err,1.3)
    if alt and sum(u<0 and v<0 for u,v in zip(idx,ia))>max(1,len(ref)*.12):
        return (None,0,.65)


def mine(model,pools):
    model.eval()
    cases={}
    summary=Counter()
    for pos in (0,2):
        first,second=pools[pos:pos+2]
        # Paired sources can have different extraction order. Never join
        # non-unique transcripts (including homophones) by guessed position.
        lookup={tuple(r[1]):r for r in second}
        cnt=Counter(tuple(r[1]) for r in first+second)
        a,b=inspect(model,first),inspect(model,second)
        group=('speaker' if not pos else 'meeting')+'/'
        for row in first:
            key=tuple(row[1])
            if cnt[key]!=2 or key not in lookup:
                continue
            peer=lookup[key]
            src,dst=id(row[0]),id(peer[0])
            assert row[1]==peer[1]
            summary[group+'aligned']+=1
            for which,now,other in ((src,a[src],b[dst]),(dst,b[dst],a[src])):
                value=rival_or_none(row[1],now,other)
                if value is None:
                    continue
                cases[which]=value
                word,n,weight=value
                key0=('unreliable' if not word else 'insert' if len(word)>len(row[1])
                      else 'single' if n==1 else 'multi')
                summary[group+key0]+=1
    print('paired',dict(summary),flush=True)
    return cases,dict(summary)


def objective(x,y,t,n,part,model,rng,penalty,margin,cache):
    logits=model(x).log_softmax(-1)
    costs=F.ctc_loss(logits.transpose(0,1),y,t,n,reduction='none')
    weight=[]
    candidates=[]
    for row,len_x in zip(part,t):
        ref=row[1]
        alt,width,p=cache.get(id(row[0]),(None,0,1.))
        weight.append(p)
        if alt is None:
            alt,width=rival(ref,[],len_x,rng)
        candidates.append((alt,width))
    lengths=[len(seq) for seq,_ in candidates]
    target=np.zeros((len(part),max(lengths)),dtype='<i8')
    for k,(entry,_) in enumerate(candidates):
        target[k,:len(entry)]=entry
    other=F.ctc_loss(logits.transpose(0,1),torch.from_numpy(target).cuda(),t,lengths,reduction='none')
    width=torch.tensor([size for _,size in candidates],device=x.device)
    weights=torch.tensor(weight,device=x.device)
    diff=(other-costs)/width.clamp_min(1)
    loss=F.softplus(margin-diff).clamp_max(9.)
    risk=torch.where(width>0,loss,0.)*weights
    return (weights*costs/torch.tensor(n,device=x.device)).mean()+penalty*risk.mean(),risk.mean()
