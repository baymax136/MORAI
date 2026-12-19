"""Localize a discrepancy with the small position model before considering any edit.

The first pass uses only the draft, audio posterior and pronunciation table.
It can request alternative decodes, never edit text. After two decodes a
different score localizes one position for a blind local test. A visible
disagreement carries time and a character index, never a guessed transcript.
"""
from dataclasses import dataclass
import numpy as np
from audio18 import clean,NOISE
from junction19 import intervals,secondary
from sequences19 import predict
from residual19 import Suspect,excerpts,contradiction
from support19 import SENSITIVE
from switchback19 import literal
import cadential19


@dataclass(frozen=True)
class Scan:
    x:str
    features:np.ndarray
    spans:list
    first:np.ndarray
    valid:tuple
    posterior:bool=False
    envelope:bool=False

    def trigger(self,full):
        cutoff=(.63 if full else .79) if self.posterior else (.58 if full else .74)
        if self.envelope:
            cutoff=.62 if full else .74
        return any(self.first[i,1]>=cutoff for i in self.valid)


def scan(state,track,text,ms,*,posterior=False,pcm=None):
    if (state is None or not 720<=ms<=23500 or NOISE.search(text) or literal(text)
            or SENSITIVE.search(text)):
        return
    located=intervals(track,text,ms)
    if not located:
        return
    x,spots,f=located
    eligible=tuple(i for i,z in enumerate(spots)
                   if z.concurrent<.44 and 100<=z.stop-z.start<=3700 and
                      0<=z.start<z.center<z.stop<=ms)
    if not eligible:
        return
    if posterior:
        from lattice19 import replace
        f=replace(f,track,x)
    if pcm is not None:
        if not posterior or len(pcm)//32!=ms:
            raise ValueError('Inconsistent waveform localization')
        import envelope19
        f=envelope19.replace(f,spots,pcm)
    return Scan(x,f,spots,predict(state,f),eligible,posterior,pcm is not None)


def assess(state,track,primary,heard):
    reads=secondary(track,primary.x,primary.spans,primary.features,heard)
    reverse=reads.copy()
    reverse[:,65:73],reverse[:,73:81]=reads[:,73:81],reads[:,65:73]
    # Both speeds are independent views of the same waveform. The order
    # in which they arrive must not affect a time marker.
    return (predict(state,reads)+predict(state,reverse))*.5


def choose(state,track,primary,heard,full,review=None):
    p=review if review is not None else assess(state,track,primary,heard)
    best=None
    for i in primary.valid:
        a=primary.first[i,1]
        b,c=p[i,1],p[i,3]
        if b<(.60 if full else .70) and c<(.65 if full else .72):
            continue
        score=float(b+.55*c+.20*a)
        if score<((1.18 if full else 1.30) if primary.posterior else (1.14 if full else 1.35)):
            continue
        if best is None or best[0]<score:
            best=(score,i,float(a),float(b),float(c))
    return best


def investigate(pcm,spot,posterior):
    ms=len(pcm)//32
    a=max(0,spot.start+30,spot.center-525)
    b=min(ms,spot.stop-35,spot.center+545)
    if b-a<265:
        a=max(0,spot.center-135)
        b=min(ms,spot.center+155)
    return Suspect(spot.center,a,b,posterior,spot.concurrent)


def dissent(x,i,heard,views):
    """An exact old join in several crops vetoes the alarm."""
    if len(views)!=8 or sum(bool(clean(t)) and not NOISE.search(t) for t in views)<5:
        return
    old=contradiction(x,i,views)
    if old>3:
        return
    left=x[max(i-2,0):i]
    right=x[i:i+2]
    whole=sum(left+right in clean(v) for v in heard)
    distinct=0
    for s in views:
        y=clean(s)
        if (left and right and y.count(left)==y.count(right)==1
                and y.index(left)+len(left)<y.index(right)):
            distinct+=1
    if whole==2 and distinct<2:
        return
    return dict(consistentJoin=old,disputedJoin=distinct,wholeJoin=whole)


def verify(editor,rec,track,text,pcm,primary,heard,tracks,trace,full):
    state=editor.heads.junction
    review=assess(state,track,primary,heard)
    if primary.posterior:
        import linking19
        result=linking19.verify(editor,rec,track,text,pcm,primary,review,heard,tracks,trace)
        if result:
            return result
    result=check_alignment(editor,rec,track,text,pcm,primary,heard,tracks,trace,full,review,state)
    if result or not primary.posterior:
        return result
    import wings19
    manual=wings19.verify(primary,pcm,rec,trace,review,tracks)
    if manual:
        return text,manual


def check_alignment(editor,rec,track,text,pcm,primary,heard,tracks,trace,full,review,state):
    choice=choose(state,track,primary,heard,full,review)
    if not choice:
        return
    quality,j,initial,q,other=choice
    spot=primary.spans[j]
    mark=investigate(pcm,spot,q)
    crops=list(excerpts(pcm,mark))
    if len(crops)!=8 or len(set(crops))<7:
        return
    answers=[rec.decode(v) for v in crops]
    trace['windows']=trace.get('windows',0)+len(crops)
    evidence=dissent(primary.x,j,heard,answers)
    if not evidence:
        return
    ms=len(pcm)//32
    extra=dict(detected=1,possibleMulti=1,junctionIndex=j,junctionReview=1,
               initialGap=round(initial,4),localGap=round(q,4),alternateGap=round(other,4),
               reviewMs=[max(0,mark.begin-290),min(ms,mark.stop+355)],**evidence)
    ready=(initial>=.70 and q>=.82 and other>=.78 and quality>=1.43)
    if primary.posterior:
        ready=(initial>=.67 and q>=.82 and other>=.39 and quality>=1.29)
    if ready:
        repair=cadential19.verify(editor,rec,track,text,pcm,spot,j,heard,answers,tracks,trace)
        if isinstance(repair,tuple):
            out,details=repair
            extra.pop('junctionReview')
            return out,{**extra,**details}
        if repair:
            extra.update(repair)
    if primary.posterior and not full and (quality<1.40 or q<.75 and other<.81):
        return
    return text,dict(extra,manual=1)

