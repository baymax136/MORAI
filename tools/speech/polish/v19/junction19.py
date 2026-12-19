"""Locate a possible gap *between* two draft characters, including both ends.

The classifier sees pronunciation alignment, uncertainty in the acoustic
posterior, and optional disagreements between independent Qwen views of the
same audio. It has no vocabulary, prompt, speaker ID or text generator.
"""
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import numpy as np
from audio18 import clean
from listen19 import moment

SPEC=dict(features=84,hidden=32,outputs=4)
LIGHT=re.compile('[嗯啊哦呃呀唔哎哈唉诶噢嘛吧哟呗啦呐咳欸]')
DIGIT=re.compile('[零〇两一二三四五六七八九十百千万亿]')
PARTICLE=re.compile('[的地得就还它这那也都才么个了过到对和要是有]',re.UNICODE)
END=re.compile('[。！？!?；;]')


@dataclass(frozen=True)
class Boundary:
    left:int
    right:int
    start:int
    stop:int
    center:int
    certainty:float
    concurrent:float


def intervals(track,text,ms):
    units,_,alignment=track.hypotheses(text)
    x=clean(text)
    if not re.fullmatch('[一-鿿]{5,100}',x) or len(units)!=len(x) or not track.events:
        return
    if any(v.value!=c for v,c in zip(units,x)) or len(alignment)<2:
        return
    side=getattr(track,'simultaneous',None)
    if side is None:
        return
    n,m=len(x),len(track.events)
    frames=len(track.logp)
    path=dict(alignment)
    ev=track.events
    confidence=np.array([0. if j not in path else ev[path[j]].probability for j in range(n)])
    import bisect
    matches=[-1,*path,n]
    freq=track.alphabet.index.words.get
    p=np.exp(np.minimum(track.logp,0.))
    nonblank=1.-p[:,0]
    top=p[:,1:].max(1)
    nxt=np.partition(p[:,1:],-2,axis=1)[:,-2]
    entropy=-(p*track.logp).sum(axis=1)/4
    power=np.column_stack((nonblank,top,nxt,entropy,side))
    def edge(i):
        if i<0 or i>=n:
            return [0.]*10
        c=x[i]
        return [1.,confidence[i],float(i in path),bool(LIGHT.search(c)),bool(DIGIT.search(c)),
                bool(PARTICLE.search(c)),min(x.count(c),5)/5.,float(len(units[i].alternatives)>1),
                float(x.count(x[max(0,i-1):i+1])>1),float(x.count(x[i:i+2])>1)]
    edges=[edge(i) for i in range(n)]+[[0.]*10]
    f=np.zeros((n+1,SPEC['features']),'f')
    spans=[]
    global_info=[n/50.,frames/150.,n/frames,m/frames,len(path)/n,len(path)/m,(m-n)/5,ms/20000.]
    for j in range(n+1):
        slot=bisect.bisect_left(matches,j)
        left,right=matches[slot-1],matches[slot]
        a=path[left] if left>=0 else -1
        b=path[right] if right<n else m
        l=ev[a].frame if a>=0 else -1
        h=ev[b].frame if b<m else frames
        start=0 if a<0 else moment(ev[a])//16
        stop=ms if b==m else moment(ev[b])//16
        p1=ev[a].probability if a>=0 else 1.
        p2=ev[b].probability if b<m else 1.
        margin=text[units[j-1].end if j else 0:units[j].start if j<n else len(text)]
        crossing=[freq(x[j-k:j+t],0) for k in (1,2,3) for t in (1,2,3)
                  if j>=k and j+t<=n and t+k<=5]
        before=max([0]+[freq(x[j-k:j],0) for k in (2,3,4) if j>=k])
        after=max([0]+[freq(x[j:j+k],0) for k in (2,3,4) if j+k<=n])
        base=global_info+edges[j-1]+edges[j]+[
            j/n, min(j/5,1.),min((n-j)/5,1.),bool(margin),bool(END.search(margin)),
            max(crossing,default=0)/12.,before/12.,after/12.,
            any(x[j-k:j]==x[j:j+k] for k in (1,2,3,4) if k<=j and j+k<=n),
            j>0 and j<n and x.count(x[j-1:j+1])>1]
        events=ev[a+1:b]
        qty=b-a-1
        need=right-left-1
        duration=max(h-l-1,0)
        extra=[e.probability for e in events]
        wins=sum(v>=.5 for v in extra)
        lo=max(0,l+1)
        hi=min(frames,h)
        inner=power[lo:hi]
        peaks=np.max(inner,0) if hi>lo else np.zeros(7)
        intensity=inner.sum(0)
        base+=[(j-left-1)/4,(right-j)/4,p1,p2,min(p1,p2),duration/8,
               (stop-start)/1000.,(duration-2.2*need)/6,qty/4,need/4,(qty-need)/3,
               wins/3.,max(extra,default=0.),sum(extra)/3.,float(qty>need),
               *peaks[:4],*(intensity[:4]/3.),*peaks[4:]]
        assert len(base)==64
        f[j,:64]=base
        at=int(round(start+(stop-start)*(j-left-.5)/(right-left)))
        if qty and not need:
            at=round((moment(events[0])+moment(events[-1]))/32.)
        concurrency=float(np.max(side[max(0,l-1):min(h+2,frames),:2]))
        spans.append(Boundary(left+1,right,start,stop,at,min(p1,p2),concurrency))
    np.clip(f,-3.,3.,out=f)
    return x,spans,f


def offsets(x,y):
    """Record insertions as well as substitutions concealing extra sounds."""
    sites={}
    if not y or not re.fullmatch('[一-鿿]{3,145}',y):
        return sites
    m=SequenceMatcher(None,x,y,autojunk=False)
    ops=m.get_opcodes()
    for k,(kind,i,j,a,b) in enumerate(ops):
        if kind=='equal':
            continue
        for u in range(i,j+1):
            # Choose the nearest disagreement when two boundaries coincide.
            v=(i,j,y[a:b],m.ratio())
            if u not in sites or b-a-j+i>len(sites[u][2])-sites[u][1]+sites[u][0]:
                sites[u]=v
    return sites


def secondary(track,x,spans,base,reads):
    if len(reads)!=2:
        raise ValueError('Expected two whole-recording rereads')
    maps=[offsets(x,clean(t)) for t in reads]
    dst=base.copy()
    dst[:,64]=1.
    probes={}
    for index,found in enumerate(maps):
        for j,(start,stop,word,quality) in found.items():
            extra=len(word)-stop+start
            phones=track.alphabet.phones(word)
            a,b=spans[j].start,spans[j].stop
            lo=max(0,a*13//1000)
            hi=min(len(track.logp),b*13//1000+1)
            matched=0
            weak=[]
            if phones and len(phones)<=8 and hi>lo:
                for phone in phones:
                    if 0<phone<track.logp.shape[1]:
                        value=float(track.logp[lo:hi,phone].max())
                        matched+=int(value>-.70)
                        weak.append(max(0.,value+8.)/8.)
            width=max(1,len(word))
            features=[1.,quality,(stop-start)/4,len(word)/4,extra/3.,matched/width,
                      sum(weak)/width,float(start==stop)]
            dst[j,65+8*index:73+8*index]=features
            dst[j,82]=max(dst[j,82],bool(word and LIGHT.fullmatch(word)))
            dst[j,83]=max(dst[j,83],bool(DIGIT.search(word)))
            if extra>0:
                probes.setdefault(j,[]).append((start,stop,word))
    for j,items in probes.items():
        dst[j,81]=float(len(items)==2 and items[0]==items[1])
    return np.clip(dst,-3.,3.)

