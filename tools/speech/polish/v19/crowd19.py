"""Verify unexplained speech at a sustained, acoustically detected overlap.

The concurrency score makes no assertion about missing words. Separately
measure what the initial draft explains, accounting for the offsets and
tempo of every replay. A hole is never filled by interleaving two speakers.
"""
from dataclasses import dataclass
import numpy as np

from alignment19 import LATIN
from listen19 import moment
from phase19 import ORIGINAL,PHASES


@dataclass(frozen=True)
class Region:
    start:int
    stop:int
    peak:int
    probability:float
    frames:int

    def focus(self,ms):
        return (max(0,min(self.peak-900,self.start-465)),
                min(ms,max(self.peak+1000,self.stop+455)))


def window(track,ms):
    activity=getattr(track,'simultaneous',None)
    if activity is None or ms<560:
        return
    p=np.asarray(activity)
    if p.ndim!=2 or p.shape[1]!=3 or not 6<=len(p)<=320 or not np.all((p>=0)&(p<=1)):
        raise ValueError('Invalid concurrency prediction')
    smooth=np.convolve(.35*p[:,0]+.65*p[:,1],(.15,.20,.30,.20,.15),mode='same')
    j=int(smooth.argmax())
    peak=float(smooth[j])
    if peak<.805:
        return
    l=h=j
    while l and j-l<26 and smooth[l-1]>=peak*.70:
        l-=1
    while h+1<len(smooth) and h-j<26 and smooth[h+1]>=peak*.70:
        h+=1
    if h-l+1<6:
        return
    def at(k):
        return min(ms,1000*(k//13)+80*(k%13))
    return Region(max(0,at(l)-135),min(ms,at(h)+165),at(j),round(peak,5),h-l+1)


def measure(tracks,text,region):
    if len(tracks)!=len(PHASES)+1:
        return
    rows=[]
    for t,(rate,pad,_) in zip(tracks,(ORIGINAL,*PHASES)):
        ev=t.events
        units,_,path=t.hypotheses(text)
        if not path or not units or len(path)<min(4,len(units)):
            continue
        times=[round((moment(e)-pad)*rate/16) for e in ev]
        first=next((k for k,z in enumerate(times)if z>=region.start),len(ev))
        end=next((k for k,z in enumerate(times)if z>region.stop),len(ev))
        left=next((i+1 for i,k in reversed(path) if k<first),0)
        right=next((i for i,k in path if k>=end),len(units))
        if (not 0<=left<=right<=len(units) or
                any(t.phone in (LATIN,-1) or t.number for t in units[left:right])):
            continue
        assigned={k for i,k in path}
        run=longest=strong=miss=0
        for k in range(first,end):
            run=run+1 if k not in assigned else 0
            if run:
                miss+=1
                strong+=int(ev[k].probability>=.67)
                longest=max(longest,run)
        rows.append((end-first-right+left,miss,strong,longest))
    if len(rows)<4:
        return
    return np.asarray(rows)


def suspect(tracks,text,zone):
    counts=measure(tracks,text,zone)
    if counts is None:
        return False
    surplus,unassigned,hard,run=counts.T
    if hard.sum()<len(counts) or run.max()<2:
        return False
    return bool(surplus.max()>=3 or np.sum(surplus>=2)>=2 or
                surplus.max()>=2 and run.mean()>=2 and unassigned.mean()>=3)


def flag(tracks,text,region,ms,*,full=False):
    if region is None:
        return
    extra=suspect(tracks,text,region)
    if not extra and not (full and region.probability>=.865 and region.frames>=9):
        return
    return dict(manual=1,detected=int(extra),possibleMulti=int(extra),overlap=1,
                hiddenSpeech=int(extra),peak=region.probability,
                reviewMs=[max(0,region.start-270),min(ms,region.stop+300)])

