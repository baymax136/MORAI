"""Mark a disputed span when weak particles vary around a reduction.

This supplements the automatic verifier. It returns an interval only.
A second or third ASR reading must already have been requested by the
audio path. Do not act on a replay cache which was merely prefetched.
"""
import re
import numpy as np
from audio18 import clean
from clockwave19 import listen,clocks,focus
from timing19 import collect
from once19 import read
from pulse19 import evaluate

PARTICLES=frozenset('的地得了啊呀呢就个嘛么吧嗯呃')
REPEAT=re.compile(r'(.{1,4})\1')


def context(x,p,w):
    prefix=x[p-2:p]+w
    suffix=[x[p:p+2]]
    if x[p] in PARTICLES and len(x)-p>=3:suffix.append(x[p+1:p+3])
    return tuple(prefix+s for s in suffix)


def agrees(x,p,w,peers):
    if (not 2<=p<=len(x)-2 or not 2<=len(w)<=4 or len(set(w))<2 or
            w in x[max(0,p-7):p+7] or REPEAT.search(x[max(p-3,0):p]+w+x[p:p+3])):return False
    patterns=context(x,p,w)
    old=x[p-2:p+2]
    return (len(peers)==2 and any(patterns[0]in s for s in peers)and
            all(old not in s and s.count(w)>x.count(w) and
                sum(s.count(a)for a in patterns)==1 for s in peers))


def counterfactual(tap,x,p,w,d,pcm):
    # Views are highly correlated. Count distinct crops, never tokens,
    # and require locality under three central and two displaced silences.
    masks=clocks(pcm,d.begin,d.end)
    if not masks:return
    patterns=context(x,p,w)
    def decode(sig):
        pool=listen(tap.scorer,tap.extract,sig,d.begin,d.end)
        return [clean(t.text)for _,_,_,t in pool if t.finished and '�'not in t.text]
    original=decode(pcm)
    if sum(any(a in s for a in patterns)for s in original)<2:return
    counts=[]
    for _,_,muted in masks:
        parts=decode(muted)
        if len(parts)<7:return
        counts.append(sum(w in t for t in parts))
    return min(counts[:2])>=1 and sum(counts[:2])>=3 and max(counts[2:])==0


def check(tap,heads,track,text,state,info,ev):
    from clockgate19 import scores,safe_word,phones,_window
    if not info.get('review') or 'regions' not in info or info.get('keepSpoken'):return
    packet=state.get('packet')
    if not packet or not isinstance(packet.get('heard'),(tuple,list)):return
    heard=packet['heard']
    if (len(heard)!=3 or heard[0]!=text or
            not all(isinstance(v,str) and 0<len(v)<=165 for v in heard)):return
    x=clean(text)
    others=list(map(clean,heard[1:]))
    if x in others or not re.fullmatch('[一-鿿]{6,96}',x):return
    # Every proposal needs at least one longer reading at a clean join.
    if max(map(len,others))<len(x)+1:return
    pcm=state['pcm']
    scene=collect(track,text,heard[1:],ev,tap.scorer.tokenizer,len(pcm)//32)
    if scene is None or scene.x!=x:return
    options=[q for q in scores(heads,scene,ev,track) if
             q.multi and q.peers and q.concurrent<.13 and q.timing>=.7 and
             q.multi_score>=.7 and q.probability>=.55 and
             agrees(x,q.p,q.word,others) and safe_word(text,x,q.p,q.word)]
    if len(options)!=1:return
    q=options[0]
    d=evaluate(tap.scorer,read(tap.extract,pcm),text,ev,[(q.p,q.word)])[0]
    if (not d.complete or not d.sameRight or not d.hasRight or
            not 2<=d.begin<=d.end<=304 or not len(q.word)<=d.extra<=8 or
            not 2<=d.movement<=9 or abs(d.trail)>1 or abs(d.onset)>2 or d.offset<1):return
    interval=focus(d.begin,d.end,len(pcm)//32)
    evidence=phones(track,d,q.word)
    if not interval or not evidence or evidence[1]>.13:return
    peaks=evidence[0]
    if (any(not np.isfinite(prob)or prob< -10. for prob,_ in peaks) or
            any(a[1]>=b[1]for a,b in zip(peaks,peaks[1:]))):return
    if counterfactual(tap,x,q.p,q.word,d,pcm):
        return _window(interval,len(pcm))
