"""A time-localized listen-back when the original transcript cannot explain a voice.

The first channel estimates a missing turn in overlapping speech. The
second one estimates local omissions in mostly single-speaker audio. No
decision here can change, remove or supply a character.
"""
from dataclasses import dataclass
import numpy as np
from crowd19 import Region


def time_at(k,ms):
    return min(ms-1,int(k//13)*1000+min(985,80*int(k%13)+35))


def filtered(trace):
    a=np.asarray(trace)
    if (a.ndim!=2 or a.shape[1]!=2 or not 6<=len(a)<=320 or
            not np.all((a>=0)&(a<=1))):
        raise ValueError('Invalid temporal evidence')
    return [np.convolve(v,(.1,.2,.4,.2,.1),'same') for v in a.T]


def span(p,j,level,width):
    a=b=j
    while a>max(j-width,0) and p[a-1]>=level:
        a-=1
    while b<min(j+width,len(p)-1) and p[b+1]>=level:
        b+=1
    return a,b


@dataclass(frozen=True)
class Point:
    center:int
    first:int
    last:int
    value:float
    region:Region

    def mark(self,ms):
        # The playback region is longer than the marker. The center of
        # the latter stays close to the peak, even for onset/end events.
        width=min(1480,max(425,(self.last-self.first)//2+250))
        return dict(manual=1,detected=1,possibleMulti=1,hiddenSpeech=1,overlap=1,
                    peak=self.region.probability,turnScore=self.value,turnScoreShown=1,
                    reviewMs=[max(0,self.center-width),min(ms,self.center+width)])


def missing_turn(activity,trace,ms,full):
    if trace is None or ms<720:
        return
    p=filtered(trace)[0]
    a=np.asarray(activity)
    if a.shape!=(len(p),3) or not np.all((a>=0)&(a<=1)):
        raise ValueError('Invalid overlap trace')
    crowd=np.convolve(.35*a[:,0]+.65*a[:,1],(.15,.20,.30,.20,.15),'same')
    j=int(p.argmax())
    peak=float(p[j])
    minimum=.66 if full else .805
    if peak<minimum:
        return
    lo,hi=span(p,j,max(.37,.72*peak),23)
    nearby=float(max(crowd[lo:hi+1]))
    if hi-lo<3 or nearby<.74 or np.sum(crowd[lo:hi+1]>=.58)<3:
        return
    # The maximum of overlap itself can occur elsewhere in the file.
    # Retain only activity close to the text-conditioned peak.
    center=time_at(j,ms)
    first,last=time_at(lo,ms),time_at(hi,ms)
    reg=Region(max(0,first-245),min(ms,last+275),center,round(nearby,5),hi-lo+1)
    return Point(center,first,last,round(peak,5),reg)


class Detector:
    """Load only in audio mode. Pure text on CPU does not depend on torch."""
    def __init__(self,weights,device):
        import torch
        from absence19 import Missing,CONFIG
        model=Missing(**CONFIG)
        model.load_state_dict({k:torch.from_numpy(a) for k,a in weights.items()},strict=True)
        self.device=device
        self.model=model.to(device).eval()

    def __call__(self,track,text):
        import torch
        from absence19 import features
        if not 6<=len(track.logp)<=320 or getattr(track,'simultaneous',None) is None:
            return
        if track.logp.shape[1]!=412 or len(text)>230:
            return
        with torch.inference_mode():
            x=torch.from_numpy(features(track,text)).to(self.device)
            result=self.model(x[None]).sigmoid()[0].cpu().numpy()
        if len(track.logp)!=len(result):
            raise ValueError('Temporal evidence length mismatch')
        filtered(result)
        return result

