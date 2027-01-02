"""Look for a word collapsed into a neighbour. The detector does not need a transcript label."""
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import numpy as np

from audio18 import clean,HAN,NOISE,NAME_BEFORE,NAME_AFTER,CRITICAL
from bridge19 import risk
from listen19 import moment,waveform
from edges19 import clean_wave
from phase19 import agreement,Option
from support19 import SENSITIVE,UNCERTAIN,FILL,REPEATED,false_start
from switchback19 import literal


PARTIAL=re.compile(r'[这那之嗯呃其什怎个就所然而或哪的为在到是比跟像以呗]')
DIRECT=re.compile(r'(?:(?:我|你|他|她|它|咱|您)们|咱俩|大家)')
RISK=re.compile(r'太|真的|确实|需要|必须|一定|应当|尽快|可能|还得|竟然|只要|最好|希望|已经|已经是|刚才|当时|完成|签|付|价格|昨天|今天|明天|下周|分析|要求|至少|是不是|对不对|有点儿|确定|希望|如果|才能|免除|停止|喜欢|责任|同意|接受|确认|本人')
PUNCT=re.compile('[，,、；;。？！?!]')
FENCE=re.compile(r'[：“”"「」『』《》#@/\\\n]')


@dataclass(frozen=True)
class Fragment:
    index:int
    start:int
    end:int
    ambiguous:int
    neighbors:int
    confidence:float


def regions(track,text,pcm,full=False):
    if (not 11<=len(text)<=136 or literal(text) or SENSITIVE.search(text) or FENCE.search(text)
            or NOISE.search(text) or not 1.7*32000<=len(pcm)<=19.9*32000):
        return []
    u,_,match=track.hypotheses(text)
    if not 9<=len(u)<=96 or len(match)<max(6,.56*len(u)):
        return []
    idx=dict(match)
    candidates=[]
    for i in range(3,len(u)-3):
        here=u[i]
        punct=text[here.end:u[i+1].start]
        if not PUNCT.fullmatch(punct) or not PARTIAL.fullmatch(here.value):
            continue
        if text[here.start-1:here.start] in '，,、；;。？！?!':
            continue
        if not all(HAN.fullmatch(x.value) for x in u[i-3:i+4]):
            continue
        if any(k not in idx for k in (i,i+1,i+2,i+3)) or idx[i+3]-idx[i+1]!=2:
            continue
        if (idx[i+1]-idx[i]>3 or NAME_AFTER.match(text[u[i+1].start:u[i+1].start+5])
                or NAME_BEFORE.search(text[max(0,here.start-4):here.start])):
            continue
        # One on-path stub with an uncertain first flank. The quiet interval
        # itself is never sufficient evidence for filling it with a word.
        lost=sum(k not in idx for k in range(i-3,i))
        if lost<(1 if full else 2) or not any(k in idx for k in range(max(0,i-6),i)):
            continue
        a,b=track.events[idx[i]],track.events[idx[i+1]]
        begin,end=moment(a)//16,moment(b)//16
        if not 235<=end-begin<=780 or b.probability<.62:
            continue
        center=np.frombuffer(pcm,'<i2')[(begin+35)*16:(end-50)*16]
        if len(center)<1200 or np.std(center)<28:
            continue
        strength=min(track.events[idx[k]].probability for k in range(i+1,i+4))
        if strength<.42:
            continue
        candidates.append(Fragment(i,begin,end,lost,3,strength))
    return sorted(candidates,key=lambda z:(-z.ambiguous,-z.confidence))[:1]


def gain(wave):
    """Slow local gain control, without hard gating quiet consonants."""
    y=wave.astype(np.float32)
    frames=np.pad(y,(0,640-len(y)%640)).reshape(-1,640)
    env=np.sqrt((frames*frames).mean(-1)+1.)
    env=np.convolve(np.pad(env,(1,1),mode='edge'),[.25,.5,.25],'valid')
    scale=np.clip((2500/(env+15.))**.68,.4,12.)
    y*=np.interp(np.arange(len(y)),np.arange(len(scale))*640+320,scale)
    return np.clip(y,-30000,30000).astype('<i2')


def excerpts(pcm,start,end):
    source=np.frombuffer(pcm,'<i2')
    for left,right,speed,fx,pad in [(1470,1490,1.,2,4530),(1060,1180,.936,1,2496),
                                     (1320,1490,.874,0,4128),(775,880,1.,0,3200),
                                     (590,590,.894,2,1536),(1290,1120,.91,3,6784),
                                     (2050,2220,.948,0,2816),(810,615,1.049,2,2512)]:
        x=source[max(0,(start-left)*16):min(len(source),(end+right)*16)]
        if fx&1:
            x=clean_wave(x)
        if fx&2:
            x=gain(x)
        wave=waveform(x,speed,pad)
        if wave is not None:
            yield wave


def splice(track,text,zones,rechecks):
    """When the two transcripts discard opposite parts, intersect them with timed phones.

    Every alternative must be heard as a single phrase on the original waveform.
    A substituted subject always remains a listen-back request.
    """
    if not zones:
        return
    units=track.alphabet.split(text)
    old=[v.value.casefold() for v in units]
    bank=defaultdict(dict)
    for k,s in enumerate(rechecks):
        if not s or s==text or literal(s) or NOISE.search(s) or len(s)>192:
            continue
        new=track.alphabet.split(s)
        nxt=[v.value.casefold() for v in new]
        for kind,i,j,a,b in SequenceMatcher(None,old,nxt,autojunk=False).get_opcodes():
            if kind!='replace' or not (1<=j-i<=4 and 2<=b-a<=6 and min(i,a,len(old)-j,len(nxt)-b)>=3):
                continue
            if old[i-3:i]!=nxt[a-3:a] or old[j:j+3]!=nxt[b:b+3]:
                continue
            certain=old[i:j]
            word=''.join(nxt[a:b])
            left=''.join(old[:j])
            right=''.join(old[j:])
            if (not HAN.fullmatch(''.join(certain)+word) or len(set(word))<2 or FILL.fullmatch(word)
                    or FENCE.search(s+text) or PUNCT.search(text[units[i].start:units[j].start])
                    or false_start(left,word,right) or UNCERTAIN.search(word) or SENSITIVE.search(text+word)):
                continue
            if any(v in text for v in ('分别','回答','两人','刚说','另一个','改口','问道','你说','他说','她说')):
                continue
            for zone in zones:
                if not (i<=zone.left<=j and zone.right in (j,j-1) and zone.count>=3):
                    continue
                hits=agreement(zone,new[a:b])
                if len(hits)<3 or not any(v.view==0 for v in hits):
                    continue
                peak=max(hits,key=lambda z:z.confidence)
                if (peak.confidence<.61 or peak.flanks<5 or not 100<=peak.end-peak.start<=650
                        or peak.end-peak.start<55*len(word)):
                    continue
                cut=units[j].start
                proposed=text[:cut]+word+text[cut:]
                if REPEATED.search(clean(proposed)) or not left[-3:]+word+right[:3] in clean(proposed):
                    continue
                guard=bool(DIRECT.fullmatch(word) or risk(clean(text),clean(proposed),len(left),len(left),word)
                            or RISK.search(word) or word in clean(text))
                bank[j,word][k]=(proposed,left,right,hits,peak,guard,zone)
    for (index,word),found in bank.items():
        proposed,left,right,hits,peak,guard,zone=next(iter(found.values()))
        yield Option(proposed,word,index,index,peak.start,peak.end,len(found),len(hits),
                     peak.confidence,zone.count,min(12,len(left))+min(12,len(right)),guard,False,left,right)


def bridge_evidence(editor,track,text,pcm,net,c):
    lo,hi=c.start,c.end
    edge=c.word+c.compare_right[:2]
    full=c.compare_left[-2:]+edge
    long=c.compare_left[-4:]+edge+c.compare_right[2:4]
    reads=[clean(net.decode(clip)).casefold() for clip in excerpts(pcm,lo,hi)]
    count=lambda z:sum(z in s for s in reads)
    hits=count(edge)
    both=count(full)
    if hits<5 or both<1:
        return
    evidence=dict(windows=len(reads),focused=both,coreHits=hits,nearSequence=count(long),
                  phaseVotes=c.support,phaseStrength=c.strength,agreement=c.observed,multi=1,
                  collapsed=1,reviewMs=[max(0,lo-180),min(len(pcm)//32,hi+200)])
    values=editor.attribution(net.models,pcm,text,c.proposed,lo,hi,phases=True)
    if not values:
        return text,dict(evidence,manual=1,incompleteCheck=1)
    wins,masked,_,controls=values
    lift=np.subtract(wins,masked)
    if len(controls)!=len(wins):
        return
    proof=dict(maskedDrop=round(float(np.median(lift)),3),specific=round(float(np.median(controls)),3),
               spatialVotes=int(np.sum(np.asarray(controls)>2.)),phaseConfirm=sum(v>0 for v in wins),
               languageScore=round(float(np.median(wins)),3),attribution=1)
    evidence.update(proof)
    if (evidence['spatialVotes']<5 or evidence['specific']<4. or evidence['phaseConfirm']<1 or
            evidence['maskedDrop']<9. or min(lift)<3.):
        return
    if (not c.caution and both>=4 and count(long)>=2 and evidence['phaseConfirm']>=4
            and evidence['languageScore']>=1. and evidence['maskedDrop']>=12.):
        return c.proposed,dict(evidence,accepted=1,added=len(c.word))
    return text,dict(evidence,manual=1)


def choose_windows(pcm,start,end):
    raw=np.frombuffer(pcm,'<i2')
    for left,right,rate,pad in [(930,770,1.,2048),(1530,1570,.95,5984),(1020,1110,.97,4368),(1780,1340,1.,3840)]:
        wave=waveform(raw[max(0,(start-left)*16):min(len(raw),(end+right)*16)],rate,pad)
        if wave is not None:
            yield wave


def fragments(editor,track,text,pcm,net,area):
    """Allow one incomplete syllable next to a clause break. Demand both original flanks."""
    units=track.alphabet.split(text)
    stub=units[area.index]
    left,right=clean(text[:stub.start]),clean(text[stub.end:])
    if min(len(left),len(right))<3 or not HAN.fullmatch(left[-3:]+stub.value+right[:3]):
        return
    if re.search(r'[我你他她您咱]说|听说|那个人|不是|还是说|改口|没有|不到|不对|另一|口误|或者|不同',text):
        return
    lo,hi=area.start,area.end
    # Stop if two views cannot agree on both flanks, even in deep mode.
    heard=[clean(net.decode(pcm0)) for pcm0 in excerpts(pcm,lo-270,hi+30)]
    bag=defaultdict(set)
    # The two-character anchor may occur twice within a restart. Require
    # a third character and enumerate overlapping occurrences.
    rx=re.compile('(?='+re.escape(left[-3:])+'([一-鿿]{3,7}?)'+re.escape(right[:3])+')')
    for j,s in enumerate(heard):
        for term in rx.findall(s):
            if term==stub.value or term in clean(text) or FILL.fullmatch(term) or len(set(term))<=1:
                continue
            bag[term].add(j)
    strongest=sorted(((len(v),w) for w,v in bag.items()),reverse=True)
    if not strongest:
        return
    votes,word=strongest[0]
    if (votes<3 or len(strongest)>1 and strongest[1][0]+1>=votes or
            false_start(left,word,right) or UNCERTAIN.search(word) or SENSITIVE.search(word) or RISK.search(word)):
        return
    out=text[:stub.start]+word+text[stub.end:]
    if (risk(clean(text),clean(out),len(left),len(left)+1,word) or REPEATED.search(clean(out))
            or CRITICAL.findall(clean(out))!=CRITICAL.findall(clean(text))):
        return
    near=left[-3:]+word+right[:3]
    long=left[-4:]+word+right[:4]
    extra=sum(near in s for s in heard)
    wide=sum(long in s for s in heard)
    if extra<2:
        return
    # Use distinct cut positions as a holdout for the phrase proposed above.
    # A longer match may not hide a second possible insertion at the same site.
    follow=[clean(net.decode(part)) for part in choose_windows(pcm,lo,hi)]
    checked=sum(near in s for s in follow)
    if checked<2 or any(any(z!=word for z in rx.findall(s)) for s in follow if near not in s):
        return
    heard.extend(follow)
    extra+=checked
    votes+=checked
    wide+=sum(long in s for s in follow)
    info=dict(fragment=1,agreement=votes,focused=extra,nearSequence=wide,windows=len(heard),multi=1,
              reviewMs=[max(0,lo-220),min(hi+220,len(pcm)//32)])
    # Challenge the proposed expansion against the one heard syllable, with
    # a narrow window following its onset and two displaced masks.
    masked_start=lo+min(50,(hi-lo)//6)
    masked_end=hi+min(30,(hi-lo)//8)
    results=editor.attribution(net.models,pcm,text,out,masked_start,masked_end,phases=True)
    if not results:
        return text,dict(info,manual=1,incompleteCheck=1)
    wins,masked,_,controls=results
    lift=np.subtract(wins,masked)
    info.update(maskedDrop=round(float(np.median(lift)),3),phaseConfirm=sum(v>0 for v in wins),
                attribution=1,languageScore=round(float(np.median(wins)),3))
    if len(controls)!=len(wins) or info['phaseConfirm']<3 or max(wins)<2.:
        return
    info.update(specific=round(float(np.median(controls)),3),
                spatialVotes=int(np.sum(np.asarray(controls)>2.)))
    if info['specific']<3. or info['spatialVotes']<5 or info['maskedDrop']<2.:
        return
    onset=lambda v:track.alphabet.names[v.phone][:2]
    first=track.alphabet.split(word)[0]
    # A similar onset is supporting evidence, not proof of the word.
    shared=min(first.phone,stub.phone)>0 and onset(first)==onset(stub)
    if (votes>=6 and extra>=6 and wide>=4 and info['phaseConfirm']>=4 and info['specific']>=5.
            and info['languageScore']>0. and min(wins)>-6. and info['spatialVotes']==6 and shared
            and 2<=len(word)-1<=4 and not DIRECT.search(word) and not re.search('[时量数他她它们你我咱]',word)):
        return out,dict(info,accepted=1,added=len(word)-1)
    return text,dict(info,manual=1)

