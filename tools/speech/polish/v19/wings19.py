"""A two-sided listening test for a short phrase absent from *all* whole views.

This layer can only mark a region. Repeated window decodes are correlated.
In particular, a fluent middle window alone does not license a subject,
obligation or negation. Ignore the other end of a language switch.
"""
from collections import Counter
import re
import numpy as np
from audio18 import clean,NOISE
from alerts19 import IMPORTANT,MODAL,PREFIX
from linking19 import pieces
from listen19 import moment
from phase19 import ORIGINAL,PHASES
from switchback19 import literal

INITIAL=re.compile(r'(?:(?:这个|那个|就是|嗯|哦|呃|啊|所以|然后){1,2})')
ONSET=re.compile(r'自己|咱们|就是|如果|既然|现在|目前|今天|有些|以后|没有|一开始|确实|觉得|打算|应该|需要|必须|感觉|这次|那个|这个|这边|这里|可以|准备|肯定|一般|这样|其实|已经|平时|还是|可以|考虑|认为|喜欢|主要|想要|正在|刚才')


def opening(x,j,s):
    return (1<=j<=4 and j+4<len(x) and INITIAL.fullmatch(x[:j]) and ONSET.match(x[j:])
            and 185<=s.start<1650 and 355<=s.stop-s.start<=810 and s.certainty>.50
            and not x[j:].startswith(('他们','我们','咱们','你们')))


def stage(x,j,s,first,gap,secondary):
    if (s.left!=j or s.right!=j or s.concurrent>.16 or
            not 235<=s.stop-s.start<=1450 or s.certainty<.42):
        return
    if j==len(x) and gap>.84 and first>.80 and s.stop-s.start>=370:
        return 'end'
    if not j and gap>.78 and first>.75 and s.stop-s.start>=425:
        return 'head'
    if 2<=j<=len(x)-2 and first>=.72 and gap>=.8 and (
            gap+.46*secondary>=1.075 or first>=.92 and gap>.90):
        return 'mid'
    if opening(x,j,s):
        return 'open'


def cue(word):
    return (2<=len(word)<=4 and bool(IMPORTANT.fullmatch(word) or
             MODAL.fullmatch(word) or PREFIX.fullmatch(word)))


def compact(s):
    return clean(s) if isinstance(s,str) and 0<len(s)<120 and not NOISE.search(s) and not literal(s) else ''


def proposals(x,j,views,kind):
    """Require an independently cropped left context, including at the tail."""
    left=x[max(0,j-2):j]
    right=x[j:j+2]
    if kind=='head':
        # Mark audible speech in a different language, without surfacing a
        # possibly hallucinated word or inferring a connector after it.
        voted=Counter(v.casefold() for v in views[:4] if re.fullmatch('[A-Za-z]{4,13}',v))
        if voted and max(voted.values())>=4:
            yield '',4
        return
    if len(left)<2:
        return
    votes=Counter()
    for s in views[:4]:
        if s.count(left)!=1:
            continue
        suffix=s.split(left)[1]
        for k in range(2,min(len(suffix)+1,5)):
            word=suffix[:k]
            if (cue(word) and not right.startswith(word) and not word.startswith(right[:1] or ' ')
                    and not x[:j].endswith(word) and left+word+right not in x):
                votes[word]+=1
    yield from ((word,n) for word,n in votes.items() if n>=(2 if kind=='end' else 3))


def supported(x,j,views,kind):
    if len(views)!=12:
        return
    left=x[max(0,j-2):j]
    right=x[j:j+2]
    passed=[]
    for word,n in proposals(x,j,views,kind):
        a=sum(bool(s) and s.count(word+right)==1 for s in views[4:8])
        b=sum(bool(s) and s.count(left+word+right)==1 for s in views[8:])
        if kind=='head':
            if sum(bool(s) and right in s for s in views[4:])<4:
                continue
        elif kind=='end':
            if (a<1 or b<1 or not any(s==word for s in views[4:8])):
                continue
        elif a<3 or b<1 or a+n+b<8 or (kind!='open' and b<2):
            continue
        passed.append(dict(listenFor=word,leftVotes=n,rightVotes=a,joinVotes=b,
                           languageBoundary=int(kind=='head')))
    if len(passed)==1:
        return passed[0]


def pronoun(tracks,x,j,point):
    """Detect an unstressed plural ending using the local CTC posterior.

    A strong aligned stem and two complete phase sequences are needed.
    A homophonic stem is never resolved to a gender or a spelling.
    """
    if (not tracks or len(tracks)!=len(PHASES)+1 or not 2<=j<=len(x)-2
            or x[j-1] in '咱我你他她它们' or x[j] in '们我你他她它咱'):
        return
    candidates=[]
    for word in ('我们','咱们','你们','他们'):
        if word in x[max(0,j-4):j+4]:
            continue
        extended=x[:j]+word+x[j:]
        gains=[]
        stems=full=0
        times=[]
        for tr,(speed,pad,_) in zip(tracks,(ORIGINAL,*PHASES),strict=True):
            align=dict(tr.hypotheses(extended)[2])
            if j in align:
                k=align[j]
                first=tr.events[k]
                when=round((moment(first)-pad)*speed/16.)
                if (point.start<=when<point.stop and first.probability>=.50 and
                        float(tr.simultaneous[first.frame,:2].max())<=.20):
                    stems+=1
                    times.append(when)
                    if j+1 in align and align[j+1]==k+1:
                        ending=tr.events[k+1]
                        end=round((moment(ending)-pad)*speed/16.)
                        if (when+30<=end<=point.stop+40 and ending.probability>=.19
                                and float(tr.simultaneous[ending.frame,:2].max())<=.20):
                            full+=1
            if not gains and not stems:
                break
            old,new=tr.likelihood(x),tr.likelihood(extended)
            if old is None or new is None:
                break
            gains.append(float(new-old))
        if (len(gains)==len(tracks) and stems>=4 and full>=2 and max(times)-min(times)<=145
                and np.isfinite(gains).all() and min(gains)>0 and np.median(gains)>1.75):
            candidates.append(dict(pronounStem=stems,pronounPhones=full,listenFor=word if word!='他们' else ''))
    if len(candidates)==1:
        return candidates[0]


def verify(scan,pcm,rec,trace,review=None,tracks=None):
    if not scan or not scan.posterior:
        return
    x=scan.x
    options=[]
    for j in scan.valid:
        s=scan.spans[j]
        first=float(scan.first[j,1])
        a,b=(float(review[j,1]),float(review[j,3])) if review is not None else (0.,0.)
        kind=stage(x,j,s,first,a,b)
        if kind:
            options.append((first+.75*a+.5*b,j,kind,first,a,b))
    if not options:
        return
    _,j,kind,first,gap,secondary=max(options)
    s=scan.spans[j]
    if not 0<=s.start<s.stop<=len(pcm)//32:
        return
    meta=dict(detected=1,possibleMulti=1,wingCheck=1,review=1,junctionIndex=j,
              reviewMs=[max(0,s.start-265),min(len(pcm)//32,s.stop+310)],manual=1,important=1)
    if kind=='mid' and first>=.82 and gap>=.80 and secondary>=.72 and s.certainty>=.62:
        check=pronoun(tracks,x,j,s)
        if check:
            return dict(meta,**check)
    windows=list(pieces(pcm,s.start,s.stop))
    if len(windows)!=12 or len({b for k,b in windows})<11:
        return
    views=[compact(rec.decode(w))for _,w in windows[:4]]
    trace['windows']=trace.get('windows',0)+len(views)
    if not list(proposals(x,j,views,kind)):
        return
    views.extend(compact(rec.decode(w))for _,w in windows[4:])
    trace['windows']+=8
    proof=supported(x,j,views,kind)
    if proof:
        return dict(meta,**proof)
