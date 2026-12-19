"""Time and alternative evidence from an unmodified Qwen3-ASR draft.

There are two clocks for a decoded token. The start estimate is made
before seeing the token. The trailing estimate observes the chosen token.
Their disagreement and the interval to the next token can reveal suppressed
speech even when all whole-recording decodes agree. A timing discrepancy
alone never licenses a textual change.
"""
from dataclasses import dataclass
from difflib import SequenceMatcher
from functools import lru_cache
import re
import numpy as np
from audio18 import clean
from junction19 import intervals,secondary
from lattice19 import replace

HAN=re.compile('[一-鿿]')
MARK=re.compile(r'[。？！；!?;]')
LIGHT=re.compile('^[哦啊呃额嗯哎噢诶呀阿欸哼唉唔昂呀嘛吧呢哈嘿呐啦]+$')
PATTERN=re.compile('^[一-鿿]{1,9}$')
MAXLEN=100


@dataclass(frozen=True)
class Choice:
    pos:int
    word:str
    index:int
    rank:int
    score:float
    shared:int=0
    rest:int=0
    peers:int=0

    @property
    def multi(self):
        return len(self.word)>=2


@dataclass
class Scene:
    text:str
    x:str
    slots:list
    features:np.ndarray
    choices:list
    locations:np.ndarray
    before:np.ndarray
    after:np.ndarray
    raw:tuple


@lru_cache(maxsize=24576)
def _piece(codec,i):
    # Only immutable vocabulary pieces. No user strings or waveforms.
    word=codec.piece(i)
    if len(word)>12 or i>=151643 or not HAN.search(word):
        return ''
    word=word.strip('，。、；：？！，.!?:;~ \n\t')
    return word if PATTERN.fullmatch(word) else ''


def add_view(x,y,emit):
    if not y or y==x or not re.fullmatch('[一-鿿]{3,145}',y):
        return
    seq=SequenceMatcher(None,x,y,autojunk=False)
    for kind,i,j,a,b in seq.get_opcodes():
        if kind=='insert' and 1<=b-a<=7 and seq.ratio()>=.60:
            emit(i,y[a:b])


def pool(x,codec,ev,peers=()):
    n=len(x)
    bank={}
    sites=[]
    offsets=[]
    a=0
    coords=[]
    for i,word in enumerate(ev.tokens):
        size=sum('一'<=c<='鿿' for c in word)
        if size:
            sites.extend([i]*size)
        coords.append((a,size))
        a+=size
        offsets.append(a)
    if len(sites)!=n:
        return
    for i,(start,width)in enumerate(coords):
        if not width and not any(c in '，。？！、；：,.!?:;' for c in ev.tokens[i]) and i+1<len(coords):
            continue
        for rank,(code,s) in enumerate(zip(ev.ids[i],ev.scores[i])):
            s=float(s)
            if s<(-13.5 if rank<4 else -9.75):
                break
            token=_piece(codec,int(code))
            if not token or x.startswith(token,start):
                continue
            # A competitor can share an unchanged prefix across a BPE
            # split. Also consider an unchanged right edge of the alternative.
            shared=0
            while shared<len(token) and start+shared<n and token[shared]==x[start+shared]:
                shared+=1
            if shared>max(width,4):
                continue
            p=start+shared
            rest=token[shared:]
            for right in range(min(3,len(rest)-1),-1,-1):
                if right and not x.startswith(rest[-right:],p):
                    continue
                z=rest[:-right] if right else rest
                if not z or len(z)>7 or LIGHT.fullmatch(z):
                    continue
                k=p,z
                if k not in bank or s>bank[k].score:
                    bank[k]=Choice(p,z,i,rank,s,shared,right)
    right=np.asarray(sites+[len(ev.tokens)-1],np.int32)
    def emit(p,z):
        if LIGHT.fullmatch(z):return
        old=bank.get((p,z),Choice(p,z,int(right[p]),12,-16.))
        bank[p,z]=Choice(p,z,old.index,old.rank,old.score,old.shared,old.rest,old.peers+1)
    for word in peers:
        add_view(x,clean(word),emit)
    return list(bank.values()),right,np.asarray(coords,np.int32)


def peaks(ev):
    from teacher19 import ROLES
    def group(keys,delay=False):
        values=ev.peaks[:,[ROLES.index(z)for z in keys]]
        if delay:
            values=values[np.minimum(len(values)-1,np.arange(len(values))+1)]
        return values
    a=group([(21,8),(21,9),(16,14)])
    b=group([(24,6),(26,3),(20,15)])
    c=group([(11,2),(6,6),(11,13)],True)
    d=group([(18,5),(19,4),(19,5),(19,7),(20,14),(22,7),(26,5)])
    return a,b,c,d


def acoustic(ev,right,coords,n):
    a,b,c,d=peaks(ev)
    t=ev.frames
    first=np.median(a[:,:,0],1)
    end=np.median(b[:,:,0],1)
    last=c[:,0,0]
    positions=np.arange(n+1)
    left=np.r_[right[0],right[:-1]]
    st=first[right].copy()
    stop=last[left].copy()
    st[-1]=t
    stop[0]=-1
    sub=coords[right,0]
    width=coords[:,1].astype('f')
    inside=(positions>sub)&(positions<n)
    # Interpolate only inside a fused token. Retain a separate indicator.
    fraction=(positions-sub)/np.maximum(1,width[right])
    mid=st+fraction*np.maximum(1,last[right]-st+1)
    st[inside]=mid[inside]
    stop[inside]=mid[inside]-1
    next_start=first[np.minimum(right+1,len(first)-1)]
    pre=np.r_[0.,first[left[1:]]]
    dry=last[right]-first[right]+1
    wide=end[right]-first[right]+1
    offset=width[right]
    def delta(v):
        return np.clip(np.asarray(v)*.2,-2.5,2.5)
    rows=[delta(st-stop),inside,fraction,width[left]/4,offset/4,
          delta(st-pre-2*width[left]),delta(st-last[left]),delta(st-end[left]),
          delta(stop-pre+1-2*width[left]),delta(dry),delta(wide),
          delta(dry-2*offset),delta(wide-2*offset),delta(dry-wide),
          delta(next_start-first[right]),delta(next_start-last[right]),
          delta(first[right]-c[right,1,0]),delta(first[right]-c[left,1,0]),
          np.minimum(1.,np.maximum(0.,(right-left-1)/2))]
    for v,center in ((a,first),(b,end),(c,last)):
        u=v[right]
        rows.extend([u[:,0,1],u[:,0,6],u[:,0,8]/12,u[:,0,9]/4,
                     u[:,1,1],u[:,2,1],v[left,0,1],v[left,0,6],
                     delta(u[:,0,0]-u[:,1,0]),delta(u[:,0,0]-u[:,2,0]),
                     delta(u[:,0,2]-center[right]),u[:,0,3],
                     delta(u[:,0,7]-center[right]),delta(center[right]-st)])
    for j in range(d.shape[1]):
        z=d[right,j]
        rows.extend([delta(z[:,0]-st),z[:,1],z[:,6],z[:,9]/4])
    for ids in (left,right,np.minimum(len(first)-1,left+1)):
        s=ev.scores[ids]
        rows.extend([ev.costs[ids]/5,ev.entropy[ids]/3,(s[:,0]-s[:,1])/10,
                     s[:,1]/10,s[:,2]/10,s[:,4]/12,s[:,9]/15])
    return rows,st,stop,first,last


def alternative_features(track,x,choices,ev,st,stop):
    n=len(x)
    f=np.zeros((n+1,24),'f')
    dates={}
    for c in choices:
        p=c.pos
        k=(p,c.multi)
        if k not in dates or c.score>dates[k].score:
            dates[k]=c
        f[p,20+int(c.multi)]+=float(c.score>-6.)/4
        f[p,22+int(c.multi)]=max(f[p,22+int(c.multi)],c.peers/2.)
    ids=track.alphabet.mapping
    freq=track.alphabet.index.words.get
    for (p,multi),z in dates.items():
        v=z.word
        lo=max(0,int(min(st[p]-1,stop[p])))
        hi=min(ev.frames,round(st[p]+max(3,len(v)*2)))
        weak=[]
        for j,ch in enumerate(v[:5]):
            phones=ids.get(ch,())
            s=max((float(track.logp[lo:hi,i].max()) for i in phones if 0<i<412 and hi>lo),default=-20.)
            weak.append(max(0.,1+s/15.))
        off=10 if multi else 0
        f[p,off:off+10]=[1.,1+z.score/16.,float(z.rank<=1),len(v)/5,z.shared/4,z.rest/3,
                       min(weak),sum(weak)/len(weak),freq(v,0)/12.,float(v in x)]
    return f


def collect(track,text,peers,ev,codec,ms):
    if len(track.logp)!=ev.frames or text!=''.join(ev.tokens) or len(peers)not in (0,2):
        raise ValueError('Stale audio clocks')
    if not 5<=len(text)<=155 or not 3<=ev.frames<=320:
        return
    obj=intervals(track,text,ms)
    if obj is None:return
    x,slots,base=obj
    result=pool(x,codec,ev,peers)
    if not result:return
    choices,right,coords=result
    base=replace(base,track,x)
    if peers:
        base=secondary(track,x,slots,base,peers)
    factors,st,stop,first,last=acoustic(ev,right,coords,len(x))
    f=alternative_features(track,x,choices,ev,st,stop)
    mat=np.column_stack([base,*factors,f]).astype('f')
    if not np.isfinite(mat).all():
        raise ValueError('Unusable audio clocks')
    return Scene(text,x,slots,mat.clip(-3.,3.),choices,right,stop,st,(first,last))

