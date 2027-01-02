"""Evidence for an insertion from a suppressed token, never a substitution.

Stage 1 is cheap. Pool information about pronunciation, duration, local
timing and ordinary alternate decodes, with no candidate string fed to ASR.
Proposal scores can only trigger verification. Even a high-ranked proposal
must be separately checked on the original audio.
"""
from dataclasses import dataclass
import re
import numpy as np
from timing19 import HAN,LIGHT
from junction19 import DIGIT,PARTICLE


def insert(text,p,word):
    starts=[m.start()for m in HAN.finditer(text)]
    if not starts or not 0<=p<=len(starts) or not re.fullmatch('[一-鿿]{1,8}',word):
        raise ValueError('Invalid insertion')
    k=starts[p] if p<len(starts) else starts[-1]+1
    return text[:k]+word+text[k:]


def provisional(c):
    return ((1<=len(c.word)<=6 and c.word!='儿') and
            (c.peers or c.rank<=5 and c.score>=(-9.2 if c.multi else -5.9) or
            c.multi and c.rank<=9 and c.score>=-6. or c.rank<=2 and c.score>=-10.9))


def score_shapes(cfg):
    f,d,h=cfg['features'],cfg['hidden'],cfg['layer']
    return {'a.weight':(d,f),'a.bias':(d,),'b.weight':(h,d),'b.bias':(h,),
            'out.weight':(cfg['outputs'],h),'out.bias':(cfg['outputs'],)}


def estimate(weights,values):
    def affine(a,key):
        return a@weights[key+'.weight'].T+weights[key+'.bias']
    def activate(a):
        return a/(1.+np.exp(-a.clip(-30.,30.)))
    y=affine(activate(affine(activate(affine(values,'a')),'b')),'out')
    if not np.isfinite(y).all():
        raise ArithmeticError('Unstable candidate estimate')
    return 1./(1.+np.exp(-y.clip(-30.,30.)))


def symbols(track,s):
    mapping=track.alphabet.mapping
    return tuple(mapping.get(c,())for c in s)


def pronounced(track,s,c,ev,choices,mapping,phones):
    p=c.pos
    z=c.word
    left=s.x[:p]
    right=s.x[p:]
    alternate=symbols(track,z)
    length=len(z)
    def overlap(q,r):
        return bool(q and r and any(x in q for x in r))
    def count(a,b):
        return sum(overlap(q,r) for q,r in zip(a,b))
    def common(x,y):
        for i,(a,b)in enumerate(zip(x,y)):
            if a!=b:return i
        return min(len(x),len(y))
    def skew(i):
        return float(i)/max(1,length)
    alike=[v for v in choices if v.index==c.index and v.word!=z]
    competitor=[v for v in choices if v.multi and v.word!=z]
    most=max([v.score for v in alike],default=-16.)
    top=max([v.score for v in competitor],default=-16.)
    freq=track.alphabet.index.words.get
    before=phones[p-1]if p else ()
    after=phones[p]if right else ()
    cost=float(ev.costs[c.index])
    st=s.after[p]
    post=s.raw[1][s.locations[p]]
    ending=(ev.frames if not right else min(ev.frames,post+1))
    score=c.score
    values=[
        length*.25,float(length>=2),c.rank/8.,float(c.rank<2),score*.1,
        (score-cost)*.1,(score-most)*.1,(score-top)*.1,c.shared*.33,c.rest*.5,c.peers*.5,
        float(c.index==s.locations[p]),float(c.index<s.locations[p]),cost/6,
        float(ev.entropy[c.index])*.33,ev.scores[c.index,0]/6,(ev.scores[c.index,0]-ev.scores[c.index,1])/8,
        float(z in left),float(z in right),float(z[:1] in s.x),float(z[-1:] in s.x),
        float(left.endswith(z)),float(right.startswith(z)),float(z.startswith(right[:1] or ' ')),
        float(z.endswith(left[-1:] or ' ')),overlap(alternate[0],before),overlap(alternate[-1],before),
        overlap(alternate[0],after),overlap(alternate[-1],after),
        skew(count(alternate,phones[p:])),skew(count(alternate[::-1],phones[:p][::-1])),
        skew(common(z,right)),skew(common(z[::-1],left[::-1])),
        float(PARTICLE.fullmatch(z) is not None),float(DIGIT.search(z)is not None),
        float(c.word in ('了','的','是','们','地','得')),float(len(set(z))==1),freq(z,0)/12,
        max((freq(left[-i:]+z,0)for i in (1,2) if len(left)>=i),default=0)/12,
        max((freq(z+right[:i],0)for i in (1,2) if len(right)>=i),default=0)/12,
        (st-s.before[p]-2*length)/5,(ending-st-2*length)/5,
        (ending-s.before[p]-2*length)/5]
    # Test phones against frames predicted by two independently positioned
    # clocks. Exclude reusing a single high-energy vowel for two characters.
    n=len(track.logp)
    center=int(st)
    lo=max(0,min(int(s.before[p])+1,center-1))
    lo=max(center-6,lo)
    hi=min(n,center+max(5,2*length+1))
    full=track.logp
    ons=[]
    fits=[]
    future=[]
    ago=[]
    proba=[]
    during=[]
    previous=lo-1
    for j,ids in enumerate(alternate):
        allowed=tuple(a for a in ids if 0<a<411)
        if not allowed or hi<=lo:
            peak=np.full(1,-24.,'f')
        elif len(allowed)==1:
            peak=full[lo:hi,allowed[0]]
        else:
            peak=full[lo:hi,allowed].max(-1)
        offset=int(peak.argmax())
        onset=lo+offset
        ons.append(onset-center)
        first=max(0,previous+1-lo)
        cut=max(0,min(len(peak),center-lo))
        value=float(peak[offset])
        fits.append(max(-24.,value))
        proba.append(max(-24.,float(peak[first:].max())) if first<len(peak) else -24.)
        future.append(max(-24.,float(peak[cut:].max())) if cut<len(peak) else -24.)
        ago.append(max(-24.,float(peak[:cut].max())) if cut else -24.)
        during.append(value>=-.65)
        previous=max(previous,onset)
    values.extend([min(fits)/12,max(fits)/12,skew(sum(fits))/12,skew(sum(future))/12,
                   skew(sum(ago))/12,skew(sum(proba))/12,min(proba)/12,ons[0]/6.,ons[-1]/6.,
                   (ons[-1]-ons[0])/6.,skew(sum(during)),
                   skew(sum(ons[i]<ons[i+1]for i in range(length-1))),float(length==1 or ons[0]<ons[-1])])
    # Alignment support on the nearest matched acoustic anchors.
    start=mapping.get(p-1)
    stop=mapping.get(p)
    leftok=(start is not None or not left)
    rightok=(stop is not None or not right)
    u=start+1 if start is not None else (0 if not left else -1)
    v=stop if stop is not None else (len(track.events)if not right else -1)
    extra=track.phones[u:v] if leftok and rightok and u<=v else ()
    agreement=sum(q in ids for q,ids in zip(extra,alternate))
    weak=sum(any(v in ids for v in extra)for ids in alternate)
    values.extend([leftok,rightok,float(bool(extra)),len(extra)/4.,(len(extra)-length)/4.,
                   skew(agreement),skew(weak),agreement==length and len(extra)==length])
    return values


def rows(scene,ev,track):
    candidates=[c for c in scene.choices if provisional(c)]
    if not candidates:
        return [],None
    by={}
    for c in candidates:
        by.setdefault(c.pos,[]).append(c)
    path=dict(track.hypotheses(scene.text)[2])
    phones=symbols(track,scene.x)
    context=[pronounced(track,scene,c,ev,by[c.pos],path,phones)for c in candidates]
    pos=[v.pos for v in candidates]
    feat=np.column_stack([scene.features[pos],np.asarray(context,'f')])
    if not np.isfinite(feat).all():
        raise ArithmeticError('Bad acoustic features')
    return candidates,feat.clip(-3.,3.)

