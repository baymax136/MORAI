"""Align weak qualifiers and compressed speech for listen-back.

A slower second pass is limited to a suspect time interval. An audible change
of speaker, modality or order is a question for the user. These functions
cannot return replacement text.
"""
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re

import numpy as np
from alerts19 import IMPORTANT,MODAL,LINK
from audio18 import checked,clean,HAN,NOISE
from listen19 import moment,waveform
from phase19 import ORIGINAL,PHASES
from tempo19 import balance,elongate

ORDINAL=re.compile(r'第[一二三四五六七八九十](?:个|步|点|条|项|种|就是|是)?')
PRONOUN=re.compile('咱们|我们|他们|你们|她们|它们')
POLAR=re.compile(r'([是能要可行对好会肯怕想])[不没]\1|有没有')
CUES=('不是 没有 不能 不要 一定 必须 不对 并非 可能 我们 你们 他们 咱们'
      ' 应该 只要 如果 最好 是否 可以 才能 尽量 取消 别发 改成').split()
PLANS=(ORIGINAL,*PHASES)
RISK=re.compile(r'[A-Za-z0-9《》“”【】]')


@dataclass(frozen=True)
class Spot:
    left:int
    right:int
    word:str
    cue:str
    core:str
    start:int
    stop:int
    hits:int
    agreement:int


def trigger(tracks,text):
    """Look for a partially unassigned syllable pair. No ASR reread yet."""
    if len(tracks)!=len(PLANS) or not 7<=len(text)<=146 or RISK.search(text):
        return False
    alpha=tracks[0].alphabet
    known=getattr(alpha,'_cue_pairs',None)
    if known is None:
        known=frozenset(alpha.phones(w) for w in CUES+['第'+d for d in '一二三四五六七八九十'])
        alpha._cue_pairs=known
    ambiguous=0
    for tr in tracks:
        u,_,path=tr.hypotheses(text)
        if not path or len(path)<.48*len(u):
            continue
        mapped={j:i for i,j in path}
        for j,(a,b) in enumerate(zip(tr.phones,tr.phones[1:])):
            if j in mapped and j+1 in mapped:
                continue
            if (a,b) in known and min(tr.events[j].probability,tr.events[j+1].probability)>.27:
                return True
        # In a compressed yes/no question the negative may merge into
        # the second half. Recheck the weak seam next to a matched verb.
        if any(u[i].value in '是能要会有' and tr.events[j].probability<.55 and
               j+1<len(tr.events) and j+1 not in mapped and i+2<len(u)
               for i,j in path):
            ambiguous+=1
    return ambiguous>=2


def evidence(x,heard):
    options=defaultdict(set)
    for k,s in enumerate(heard):
        if not s or len(s)>190 or NOISE.search(s) or RISK.search(s):
            continue
        y=clean(s)
        for mode,i,j,a,b in SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
            if mode not in ('insert','replace') or not 2<=b-a<=6 or j-i>3:
                continue
            z=y[a:b]
            if not HAN.fullmatch(z):
                continue
            left=min(i,a,3)
            right=min(len(x)-j,len(y)-b,3)
            if (left+right<4 and (i or right<3)) or x[i-left:i]!=y[a-left:a] or x[j:j+right]!=y[b:b+right]:
                continue
            if i!=j and (i or not LINK.fullmatch(x[i:j])):
                continue
            if a==i==0 and PRONOUN.match(z):
                cue=core=z[:2]
            elif i==j and ORDINAL.fullmatch(z):
                cue,core='',z
            elif i==j and a and POLAR.fullmatch(y[a-1:b]):
                cue=core=y[a-1:b]
            elif i==j and b<len(y) and POLAR.fullmatch(y[a:b+1]):
                cue=core=y[a:b+1]
            elif (IMPORTANT.fullmatch(z) or MODAL.fullmatch(z)) and i>=2:
                cue=core=z
            else:
                continue
            if core in x[max(0,i-3):j+3]:
                continue
            options[i,j,z,cue,core].add(k)
    return options


def locate(tracks,text,ms,heard):
    x=clean(text)
    if (len(tracks)!=len(PLANS) or not HAN.fullmatch(x) or not 7<=len(x)<=126
            or RISK.search(text) or NOISE.search(text)):
        return
    options=[]
    for (i,j,z,cue,core),views in evidence(x,heard).items():
        y=x[:i]+z+x[j:]
        base=i-1 if i and len(core)>len(z) and y[i-1:i-1+len(core)]==core else i
        high=base+len(core)
        if y[base:high]!=core or y.count(core)!=1:
            continue
        times=[]
        hits=partial=strong=0
        polar=bool(POLAR.fullmatch(core))
        for tr,(rate,pad,_) in zip(tracks,PLANS):
            _,_,path=tr.hypotheses(y)
            if len(path)<.48*len(y):
                continue
            pos=dict(path)
            left=next((pos[v] for v in (base-1,base-2,base-3) if v in pos),None)
            right=next((pos[v] for v in range(high,high+3) if v in pos),None)
            if ((base and left is None) or right is None or
                    right-(-1 if left is None else left)>len(z)+6):
                continue
            start=0 if left is None else round((moment(tr.events[left])-pad)*rate/16)
            end=round((moment(tr.events[right])-pad)*rate/16)
            keys=[pos[k] for k in range(base,high) if k in pos]
            if not keys:
                continue
            # When a hesitation before an ordinal vanishes from a path,
            # the preceding matched word can be seconds away. Use the
            # aligned inner phones as additional boundaries, never as text.
            if len(keys)>=3:
                start=max(start,round((moment(tr.events[keys[0]])-pad)*rate/16)-235)
                end=min(end,round((moment(tr.events[keys[-1]])-pad)*rate/16)+255)
            if not 120<=end-start<=1860:
                continue
            times.append((max(0,start),min(ms,end)))
            contiguous=keys[-1]-keys[0]+1==len(keys)
            probs=[tr.events[t].probability for t in keys]
            if contiguous and len(keys)==len(core) and min(probs)>.18:
                hits+=1
                strong+=int(sum(probs)>.46*len(probs))
            if sum(v>.26 for v in probs)>=max(1,len(core)-1-int(polar)):
                partial+=1
        if len(times)<3 or partial<3 or (not polar and (not hits or not strong)):
            continue
        start=int(np.median([a for a,b in times]))
        stop=int(np.median([b for a,b in times]))
        if stop-start>1650 or stop-start<150 or sum(abs(a-start)+abs(b-stop)<430 for a,b in times)<3:
            continue
        options.append(Spot(i,j,z,cue,core,start,stop,hits,len(views)))
    if len(options)==1:
        return options[0]


def stretch(x,start,stop,rate,hop):
    """Stretch a local span and crossfade into the intact context."""
    a=max(0,start*16-768)
    b=min(len(x),stop*16+960)
    if b-a<max(5*hop,1800):
        return
    src=x[a:b]
    out=elongate(src,rate,hop).astype('f')
    fade=min(560,round(.16*len(src)))
    ramp=np.hanning(2*fade)[:fade]
    if a>0:
        out[:fade]=out[:fade]*ramp+src[:fade]*(1.-ramp)
    if b<len(x):
        out[-fade:]=out[-fade:]*(1.-ramp)+src[-fade:]*ramp
    return np.rint(np.concatenate((x[:a],out,x[b:]))).astype('<i2')


def local_views(wave,lo,hi):
    src=np.frombuffer(checked(wave),'<i2')
    if not 0<=lo<hi<=len(wave)//32+1:
        return
    leveled=None
    for n,(rate,hop,margin,tempo) in enumerate((
            (.64,144,80,1.),(.54,176,35,.933),(.54,236,175,1.043),
            (.8,320,70,1.),(.6,170,0,1.),(.68,248,124,1.))):
        if n>=4 and leveled is None:
            leveled=balance(src)
        y=stretch(src if n<4 else leveled,lo-margin,hi+margin,rate,hop)
        if y is not None:
            clip=waveform(y,tempo,2200+n*260)
            if clip is not None:
                yield clip


def verify(recognizer,tracks,text,wave,heard,trace):
    """A time mark requires local corroboration. Do not disclose open words."""
    ms=len(wave)//32
    spot=locate(tracks,text,ms,heard)
    if not spot:
        return
    x=clean(text)
    word=spot.core
    lo=spot.left-int(len(word)>len(spot.word) and x[spot.left-1:spot.left]+spot.word==word)
    target=x[:spot.left]+spot.word+x[spot.right:]
    end=lo+len(word)
    left=target[max(0,lo-2):lo]
    right=target[end:end+2]
    yes=0
    for b,clip in enumerate(local_views(wave,spot.start,spot.stop)):
        s=recognizer.decode(clip)
        trace['qualifierViews']=trace.get('qualifierViews',0)+1
        v=clean(s)
        if (not NOISE.search(s) and 0<len(s)<=195 and v.count(word)==1 and
                (left and left+word in v or len(right)>=2 and word+right in v or
                 lo==0 and v.startswith(word))):
            yes+=1
        if yes>=3:
            return dict(manual=1,important=1,qualifier=1,listenFor=spot.cue,detected=1,
                        possibleMulti=1,multi=1,agreement=spot.agreement,acousticVotes=spot.hits,
                        ordinal=int(not spot.cue),polar=int(bool(POLAR.fullmatch(spot.cue))),
                        localVotes=yes,reviewMs=[max(0,spot.start-180),min(ms,spot.stop+200)])
        if yes+5-b<3:
            return
