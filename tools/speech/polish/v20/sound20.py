"""Bounded native-dictation path. Only insert an acoustically corroborated span.

The original recognition, audio posterior and the verifying clips are local
to this call. No reference text or missing-word location is accepted here.
"""
from __future__ import annotations
import re
from dataclasses import dataclass
from difflib import SequenceMatcher
import numpy as np
import audio19 as core
import pairaudio19,nativepolicy19,crowd19
from audio18 import clean,activity,CRITICAL,views,LITERAL
from listen19 import moment,waveform,quiet
from support19 import SENSITIVE,UNCERTAIN,REPEATED

MARK=re.compile('时间|日期|地点|数目|说错|改口|不是|更正|是说|应该是|改成|反了|等一下|周[一二三四五六日]|小时|几[点分]|价格|成交|不对|务必|命令|签名|过敏|电话|同名|合同|到期|剂量|改为|密码|口令|发给|人名|原话|叫做|口误|换成|还是要|我说的是')
DANGER=re.compile(r'[不没未别也只已还要无他她它我你们您咱谁时天去年月日点钱数次分前后左右第零两〇千万几百亿对错]|必须|可以|如果|更改|肯定|或许|同意|允许|除非|除了|以前|以后|可能|要求|需要|并非|宁可|大概|大约|真的要|尽量|大于|小于|或者|说是|明明|仍然|稍微|更加|很多|不许|千万|随便|好像|应该|一直|差点|大多|大部分')
HAN=re.compile('[一-鿿]+')
BOUNDARY=re.compile('[。！；：？.!?;\n]')


@dataclass(frozen=True)
class Site:
    a:int
    b:int
    u:int
    v:int
    excess:int
    lo:int
    hi:int
    strength:float


def locate(track,text,ms):
    units,holes,path=track.hypotheses(text)
    ev=track.events
    n=len(units)
    if not 5<=n<=96 or len(path)<max(4,.52*n) or not ev:return []
    found=[]
    for h in holes:
        if h.missing<1 or h.missing>12 or h.b-h.a>3:continue
        if not h.before or not h.after:
            if h.missing<2 or max(h.before,h.after)<3:continue
        if h.missing==1 and (h.b!=h.a or min(h.before,h.after)<2):continue
        region=ev[h.u:h.v]
        if not region:continue
        peak=sum(e.probability for e in region)/len(region)
        if peak<.18:continue
        lo=max(0,moment(ev[h.u])//16-440)
        hi=min(ms,moment(ev[h.v-1])//16+680)
        span=((moment(ev[h.v])-moment(ev[h.u-1]))//16 if h.u and h.v<len(ev) else hi-lo)
        syllables=span/(1+h.b-h.a)
        if h.missing==1 and (syllables<300 or peak<.56 or
                track.alphabet.names[region[0].phone] in ('er','en','a','e','o','ya','ne','ba','ma')):continue
        score=2*min(4,h.missing)+min(1.4,syllables/500)+peak+.07*min(8,h.before,h.after)-.32*(h.b-h.a)
        found.append(Site(h.a,h.b,h.u,h.v,h.missing,lo,hi,score))
    return sorted(found,key=lambda z:-z.strength)


def clip(raw,track,site,index):
    """Include surrounding words. Never prime a re-decode with inferred text."""
    frames=track.events
    a=np.frombuffer(raw,'<i2')
    if index==0 and len(a)<16*9000:
        return list(views(raw))[1]
    context=7 if index==0 else 5
    left=site.u-context
    right=site.v+context
    lo=0 if left<=0 else max(0,moment(frames[left])-1900)
    hi=len(a) if right>=len(frames) else min(len(a),moment(frames[right])+3900)
    if lo:lo=quiet(a,lo,1120)
    if hi<len(a):hi=quiet(a,hi,960)
    if hi-lo<12800:return None
    return waveform(a[lo:hi],.963 if index==0 else 1.034,1600 if index==0 else 2720)


def alignments(x,other,site):
    candidate=clean(other)
    if not 4<=len(candidate)<=146:return
    matcher=SequenceMatcher(a=x,b=candidate,autojunk=False)
    for op,p,end,u,v in matcher.get_opcodes():
        if op!='insert' or p!=end or not 2<=v-u<=8:continue
        if p<site.a-2 or p>site.b+2 or p<2 or p>len(x)-2:continue
        word=candidate[u:v]
        if not HAN.fullmatch(word) or CRITICAL.search(word) or DANGER.search(word) or UNCERTAIN.search(word):continue
        left,right=x[p-2:p],x[p:p+2]
        if not HAN.fullmatch(left+right) or candidate.count(left+word+right)!=1 or x.count(left+right)!=1:continue
        if left+right in candidate and x.count(left+right)==1:continue
        if word in left+right or x[:p].endswith(word) or x[p:].startswith(word):continue
        if REPEATED.search(left+word+right) or len(set(word))==1:continue
        yield p,word


def prove(track,text,site,possible):
    x=clean(text)
    units=track.alphabet.split(text)
    if len(units)!=len(x) or any(u.value!=c for u,c in zip(units,x)):return
    baseline=track.likelihood(text)
    if baseline is None:return
    for p,word in possible:
        k=units[p].start
        sep=text[units[p-1].end:k]
        if BOUNDARY.search(sep) or len(sep)>1:continue
        y=text[:k]+word+text[k:]
        if CRITICAL.findall(clean(y))!=CRITICAL.findall(x) or SENSITIVE.search(clean(y)):continue
        score=track.likelihood(y)
        if score is None:continue
        gain=score-baseline
        if gain<max(1.6,.85*len(word)):continue
        revised,_,pairs=track.hypotheses(y)
        match=dict(pairs)
        aligned=[match[i]for i in range(p,p+len(word))if i in match]
        if len(aligned)<max(1,len(word)-1):continue
        if not all(site.u-1<=j<=site.v for j in aligned):continue
        start,stop=track.events[aligned[0]].frame,track.events[aligned[-1]].frame+1
        side=getattr(track,'simultaneous',None)
        if side is not None and np.max(side[start:stop,0])>.48:continue
        if min(track.events[j].probability for j in aligned)<.32:continue
        if not (p-1 in match and p+len(word) in match):continue
        if len(aligned)<len(word) and gain<4:continue
        yield y,p,word,gain,len(aligned)


def inspect(text,raw,track,rec,site):
    x=clean(text)
    first=clip(raw,track,site,0)
    if not first:return None,0
    alt=rec.decode(first)
    proposals=sorted(set(alignments(x,alt,site)))
    if not proposals:return None,1
    found=list(prove(track,text,site,proposals))
    if len(found)!=1:return None,1
    value,p,word,gain,count=found[0]
    second=clip(raw,track,site,1)
    if not second or second==first:return None,1
    echo=rec.mandarin(second) if hasattr(rec,'mandarin') else rec.decode(second)
    if (p,word) not in set(alignments(x,echo,site)):return None,2
    return (value,dict(accepted=1,added=len(word),acousticInsert=1,detected=1,possibleMulti=1,
              recoveryViews=2,matchedPhones=count,phoneGain=round(gain,2),review=1,
              reviewMs=[site.lo,site.hi],timeMarked=1)),2


# Short reduced syllables can disappear even from the best CTC path.
# A low-confidence join is a trigger, never proof of the word to insert.
FUNCTION=re.compile('(?:[这那][种样个些么类]|什么|就是|然后|比如|例如|之类|其实|的话|嗯嗯|怎么)')
FENCE=re.compile('原文|引用|原话|证词|法律|医疗|医生|授权|同意|否定|禁止|服药|不能|不许|只准|确认|金额|下单|支付|报价|限额|病例|患者|不需要|说的是|告诉|必须|安排|还是|开关|选项|记住|提到|最终|合同|答应|同音|[“”‘’「」《》]')


def reductions(track,text):
    from voicelist19 import WORDS
    units,_,pairs=track.hypotheses(text)
    x=clean(text)
    if len(x)!=len(units) or len(pairs)<.66*len(x) or not 10<=len(x)<=92 or not HAN.fullmatch(x):return []
    side=getattr(track,'simultaneous',None)
    spot=getattr(track,'voicing',None)
    if side is None or spot is None:return []
    ev=track.events
    out=[]
    for (i,a),(j,b) in zip(pairs,pairs[1:]):
        if j!=i+1 or not 3<=j<=len(x)-3 or b-a>3:continue
        if units[i].end!=units[j].start:continue
        l,r=ev[a],ev[b]
        if not (.16<l.probability<.62 and r.probability>=.73 and 3<=r.frame-l.frame<=7):continue
        if float(side[l.frame:r.frame+1,0].max())>.23:continue
        if a==0 or b>=len(ev)-1 or ev[a-1].probability<.55:continue
        if x.count(x[j-2:j+2])!=1 or re.search(r'没|别|不|未|药|姓|第|万|号|叫|转账',x[j-2:j+2]):continue
        peaks=spot[max(0,l.frame-2):l.frame+6].max(axis=0)
        evidence=max((float(peaks[k]) for k,w in enumerate(WORDS) if FUNCTION.fullmatch(w)
                      and w not in x[max(0,j-5):j+5]),default=-20.)
        if b==a+1 and evidence< -2.25:continue
        if b>a+1 and evidence< -4.8:continue
        rank=(r.frame-l.frame)*.15+(b-a-1)*.7+.24*min(1,evidence)-l.probability
        out.append((rank,j,a,b))
    return sorted(out,reverse=True)


def local_test(raw,rec,text,track,slot):
    """Hold both neighbouring words fixed. Require two original clips,
    a longer recognition and a destructive counterfactual on a memory copy.
    The excised clip may veto a candidate, it can never supply an answer.
    """
    from voicelist19 import WORDS
    _,p,a,b=slot
    x=clean(text)
    center=moment(track.events[a])
    signal=np.frombuffer(raw,'<i2')
    lo=max(0,center-22800);hi=min(len(signal),center+25800)
    site=Site(p,p,a,b,1,max(0,center//16-450),min(len(raw)//32,center//16+720),0.)
    if hi-lo<25500:return None,0
    test=signal[lo:hi]
    first=waveform(test,.963,1600)
    if not first:return None,0
    alt=rec.decode(first)
    hits={(j,w) for j,w in alignments(x,alt,site)
          if j==p and FUNCTION.fullmatch(w) and w not in x[max(0,j-6):j+6]}
    if len(hits)!=1:return None,1
    _,word=next(iter(hits))
    if word not in WORDS:return None,1
    peaks=track.voicing[max(0,track.events[a].frame-2):track.events[a].frame+6].max(axis=0)
    support=float(peaks[WORDS.index(word)])
    if support<(-4.6 if b>a+1 else -2.05):return None,1
    units=track.alphabet.split(text);k=units[p].start
    y=text[:k]+word+text[k:]
    if CRITICAL.findall(clean(y))!=CRITICAL.findall(x) or SENSITIVE.search(clean(y)):return None,1
    second=waveform(test,.988,2240)
    if not second:return None,1
    alt2=rec.mandarin(second) if hasattr(rec,'mandarin') else rec.decode(second)
    if (p,word) not in set(alignments(x,alt2,site)):return None,2
    # A long view independently locates the recovered phrase. Restrict
    # the change to the exact seam even when this pass differs elsewhere.
    whole=list(views(raw))[1]
    if whole==first:return None,2
    alt3=rec.decode(whole)
    if (p,word) not in set(alignments(x,alt3,site)):return None,3
    if center-lo<3500 or hi-center<3900:return None,3
    cut=waveform(np.concatenate([signal[lo:center-1850],signal[center+1030:hi]]),.963,1600)
    if not cut:return None,3
    ctrl=clean(rec.decode(cut))
    # Reject generic completion that survives replacement of the evidence.
    if (word in ctrl or len(ctrl)<5 or x[p:p+2] not in ctrl or
        not any(x[j:j+2] in ctrl for j in range(max(0,p-5),p-1))):return None,4
    return (y,dict(accepted=1,added=len(word),acousticInsert=1,temporalRepair=1,
        detected=1,possibleMulti=1,recoveryViews=4,sourceViews=3,contrastViews=1,
        timeMarked=1,review=1,reviewMs=[site.lo,site.hi])),4


def dispatch(editor,x,raw,recognizer,*,context='',terms=(),full=False,listener=None,**options):
    if full or options:
        return core.request(editor,x,raw,recognizer,initial=x,terms=terms,context=context,full=full,listener=listener,**options)
    if not isinstance(context,str):raise TypeError('Expected plain text context')
    if activity(raw)<10:return x,dict(silent=1)
    if not core.valid(x):return x,dict(protected=1)
    # An unrelated protection entry must not disable an otherwise
    # verified correction on re-import. The caller still applies its
    # complete, punctuation-aware term veto to the resulting text.
    if terms and not any(clean(t).casefold() in clean(x).casefold() for t in terms):
        terms=()
    track=listener(raw) if listener else editor.acoustic(recognizer.models,raw)
    pairaudio19.capture(raw,track)
    ms=len(raw)//32
    region=crowd19.window(track,ms)
    if region:
        return x,dict(overlap=1,manual=1,timeMarked=1,reviewMs=list(region.focus(ms)))
    sites=locate(track,x,ms)
    allow=not (terms or LITERAL.search(x) or MARK.search(x) or SENSITIVE.search(x) or core.history_veto(x,x,context))
    if allow and not FENCE.search(x) and (not sites or sites[0].excess<2):
        weak=reductions(track,x)
        if weak:
            candidate,reads=local_test(raw,recognizer,x,track,weak[0])
            if candidate and not core.history_veto(x,candidate[0],context):return candidate
            return x,dict(review=1,temporalCheck=1,recoveryViews=reads)
    if sites and allow:
        site=sites[0]
        result,n=inspect(x,raw,track,recognizer,site)
        if result and not core.history_veto(x,result[0],context):return result
        flags=dict(review=1,recoveryViews=n,possibleMulti=int(site.excess>=2),detected=int(site.excess>=2))
        if site.excess>=2 and site.strength>=5.1:
            flags.update(manual=1,gapReview=1,timeMarked=1,reviewMs=[site.lo,site.hi])
        return x,flags
    # Never let a language-only expansion substitute for local audio proof.
    draft=nativepolicy19.select(editor,x,track,context,terms)
    y,trace=core.confirm_editor(track,x,*draft,editor=editor)
    if y!=x and clean(x)==clean(y):return x,dict(keepSurface=1)
    if y!=x and (len(clean(x))!=len(clean(y)) or core.history_veto(x,y,context) or
                 CRITICAL.findall(clean(x))!=CRITICAL.findall(clean(y)) or MARK.search(x) or terms):
        return x,dict(keepSpeech=1)
    if y!=x and clean(x)!=clean(y):
        # Even a semantic correction needs word-level agreement on both rereads.
        agreement=[]
        for v in list(views(raw))[1:]:
            alt=recognizer.decode(v)
            agreement.append(alt)
        if not core.corroborated(x,y,agreement):return x,dict(keepHomophone=1,spellingReview=1)
        trace=dict(trace,spellingVerified=1)
    return y,trace
