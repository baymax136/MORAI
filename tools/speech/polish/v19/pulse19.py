"""Compare a proposed insert with the exact same draft on the same waveform.

Inspect original and corrected clocks separately. A common failure case is
a plausible *replacement* for the next word. Check that the old right anchor
keeps a distinct acoustic position after the candidate is inserted.
"""
from dataclasses import dataclass
import re
import numpy as np
from timing19 import peaks,HAN
from timechoice19 import insert


@dataclass(frozen=True)
class Token:
    piece:str
    left:int
    right:int
    start:float
    end:float
    tail:float
    strength:float
    tracking:float
    cost:float
    margin:float
    entropy:float
    rank:int


@dataclass(frozen=True)
class Shift:
    begin:float
    end:float
    claim:float
    anchor:float
    delta:float
    onset:float
    offset:float
    after:float
    before:float
    movement:float
    trail:float
    extra:float
    left:float
    center:float
    right:float
    rank:int
    complete:bool
    fused:bool
    leading:bool
    hasRight:bool
    sameRight:bool
    high:float
    low:float
    drag:float
    spread:float


def timeline(ev):
    a,b,c,d=peaks(ev)
    first=np.median(a[:,:,0],1)
    end=np.median(b[:,:,0],1)
    post=c[:,0,0]
    weight=a[:,:,1].mean(1)
    tail=c[:,0,1]
    tokens=[]
    pos=0
    for j,word in enumerate(ev.tokens):
        size=len(HAN.findall(word))
        s=float(ev.costs[j])
        rank=int((ev.scores[j]>s+.01).sum())
        tokens.append(Token(word,pos,pos+size,float(first[j]),float(end[j]),float(post[j]),
                      float(weight[j]),float(tail[j]),s,s-float(ev.scores[j,0]),
                      float(ev.entropy[j]),rank))
        pos+=size
    return tokens


def token_at(parts,p):
    for j,t in enumerate(parts):
        if t.right>p:return j
    return len(parts)-1


def span(parts,p,q):
    i=token_at(parts,p)
    v=token_at(parts,q-1)
    return i,v


def contrast(base,added,p,width):
    i=token_at(base,p)
    j,k=span(added,p,p+width)
    u=token_at(added,p+width)
    a=base[i]
    b=added[j]
    c=added[k]
    d=added[u]
    exists=bool(d.piece and a.piece)
    same=exists and a.piece==d.piece and a.left==p and d.left==p+width
    raw=sum(t.cost for t in base)
    revised=sum(t.cost for t in added)
    begin=b.start
    stop=c.tail
    # Width includes onset and tail frames. Negative widths are useful
    # as evidence against a restoration when the clocks cross.
    duration=stop-begin+1
    first=next((t for t in reversed(added[:j])if t.piece and t.right>t.left),None)
    cost=sum(t.cost for t in added[j:k+1])
    aim=d.start-b.start
    finish=d.tail-a.tail
    return Shift(begin,stop,cost,d.cost,revised-raw,b.start-a.start,d.start-a.start,
                d.cost-a.cost,(b.start-first.tail)if first else b.start,aim,
                finish,duration,b.strength,c.tracking,d.strength,
                max(z.rank for z in added[j:k+1]),b.left==p and c.right==p+width,
                c.right!=p+width,b.left!=p,exists,same,max(z.cost for z in added[j:k+1]),
                min(z.cost for z in added[j:k+1]),d.margin,c.end-stop)


def pair(ev,extra,p,word):
    return contrast(timeline(ev),timeline(extra),p,len(word))


def evaluate(net,feats,text,ev,options):
    from teacher19 import inspect
    codec=net.tokenizer
    targets=[insert(text,p,z)for p,z in options]
    if (not 1<=len(targets)<=12 or any(len(codec.encode(t))>180 for t in targets)):
        raise ValueError('Invalid timing batch')
    values=inspect(net,[feats]*len(options),targets)
    start=timeline(ev)
    return [contrast(start,timeline(t),p,len(z)) for t,(p,z) in zip(values,options,strict=True)]

