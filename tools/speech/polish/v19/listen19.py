"""Time-local audio requests, without passing the draft into the recognizer."""
from dataclasses import dataclass
import re
import numpy as np
from audio18 import checked,MAX_PCM
from alignment19 import LATIN,Hole


@dataclass(frozen=True)
class Region:
    start:int
    end:int
    left:int
    right:int
    score:float

    @property
    def width(self):
        return self.end-self.start


def candidates(track,text):
    units,shared,matches=track.hypotheses(text)
    # Language boundary probes are local additions, not part of the cached path.
    holes=list(shared)
    events=track.events
    n=len(units)
    m=len(events)
    if (not units or not m or len(matches)<min(3,n) or len(matches)<.43*min(m,n)):
        return []
    # A rewritten or dropped English word at either edge need not force replacement.
    if units[0].phone==LATIN:
        end=next((i for i,v in enumerate(events) if v.phone==LATIN),0)
        if 2<=end<=20:
            holes.insert(0,Hole(0,0,0,end,0,2))
    if units[-1].phone==LATIN:
        start=next((i+1 for i in range(m-1,-1,-1) if events[i].phone==LATIN),m)
        if 2<=m-start<=20:
            holes.insert(0,Hole(n,n,start,m,2,0))
    guesses=[]
    for hole in holes:
        a,b,u,v=hole.a,hole.b,hole.u,hole.v
        delta=hole.missing
        if delta<1 or delta>24 or b-a>4 or v-u>27:
            continue
        if hole.before+hole.after<2 and delta<3:
            continue
        if any(k.number for k in units[max(0,a-2):b+2]):
            continue
        span=events[u:v]
        native=[e for e in span if e.phone!=LATIN]
        if len(native)<delta-.01 or len(native)<.75*len(span):
            continue
        mean=sum(k.probability for k in native)/len(native)
        good=sum(k.probability>=.71 for k in native)
        if delta==1:
            if b!=a or mean<.90 or hole.before+hole.after<5:
                continue
        elif (mean<.48 or good<1 or (len(native)==2 and mean<.64)):
            continue
        score=min(delta,10)+1.65*mean+.09*min(10,hole.before+hole.after)-.8*(b-a)+.12*min(good,5)
        guesses.append(Region(u,v,a,b,score))
    out=[]
    for region in sorted(guesses,key=lambda z:-z.score):
        if any(z.start<region.end and region.start<z.end for z in out):
            continue
        out.append(region)
    return out[:3]


def moment(event):
    return round((event.frame//13+min(.98,(event.frame%13)*.08))*16000)


def quiet(signal,point,spread):
    # Pick a low-energy cut within a small region. Keep time priors for unvoiced consonants.
    x=max(0,int(point-spread))
    y=min(len(signal)-160,int(point+spread))
    if y<=x:
        return max(0,min(round(point),len(signal)))
    at=np.arange(x,y+1,40)
    v=signal[at[:,None]+np.arange(160)[None,:]].astype(np.float32).std(axis=1)
    v=(v+15.)*(1+.8*((at+80-point)/(spread+1))**2)
    return int(at[int(np.argmin(v))]+80)


def window(signal,events,u,v,wide=False):
    if not 0<=u<v<=len(events):
        raise ValueError('Bad event span')
    if u==0:
        a=0
    else:
        here=moment(events[u])
        prev=moment(events[u-1])
        a=quiet(signal,here-min(2400,(here-prev)*(.60 if wide else .48)+480),min(1360,(here-prev)*.25))
    if v==len(events):
        b=len(signal)
    else:
        here=moment(events[v-1])
        nxt=moment(events[v])
        b=quiet(signal,here+min(2900,(nxt-here)*(.72 if wide else .54)+650),min(1520,(nxt-here)*.25))
    return max(0,a),min(len(signal),max(a,b))


def waveform(x,speed,pad):
    if len(x)<1600:
        return None
    n=round(len(x)/speed)
    if n+pad+1920>MAX_PCM//2:
        return None
    out=np.zeros(n+pad+1920,dtype='<i2')
    if speed==1:
        out[pad:pad+n]=x
    else:
        out[pad:pad+n]=np.rint(np.interp(np.arange(n)*speed,np.arange(len(x)),x))
    return out.tobytes()


def focused(track,pcm,regions):
    """Yield only unique tight and anchored windows. No reference timestamps."""
    signal=np.frombuffer(checked(pcm),'<i2')
    seen=set()
    for width,speed,lead in [(4,1.,1600),(0,1.,2144),(8,.949,880),(1,.91,2608)]:
        for i,region in enumerate(regions):
            u=max(0,region.start-width)
            v=min(len(track.events),region.end+width)
            a,b=window(signal,track.events,u,v,bool(width))
            if (a,b,speed) in seen:
                continue
            view=waveform(signal[a:b],speed,lead)
            if view is not None:
                seen.add((a,b,speed))
                yield (i,width,a,b),view
