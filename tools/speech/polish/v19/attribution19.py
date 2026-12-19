"""Time-local support for softly pronounced speech which did not survive greedy CTC."""
from dataclasses import dataclass
from collections import defaultdict
from difflib import SequenceMatcher
import re
import numpy as np
from alignment19 import LATIN
from listen19 import moment, waveform
from audio18 import clean,HAN,NOISE,LITERAL,CRITICAL,NAME_BEFORE,NAME_AFTER
from support19 import SENSITIVE,FILL,UNCERTAIN,REPEATED,false_start
from bridge19 import risk
from switchback19 import literal

CHANGE=re.compile(r'安排|时间|号码|通知|必须|给我|我会|可能|一定|觉得|之前|之后|以前|以后|应该|本来|不行|'
                  r'但是|却|到底|估计|是否|已经|马上|需要|取消|现在|其实|要求|还要|没关系|再来|注意|也要|'
                  r'依然|等到|应该|才能|可以|我们|你们|他们|老师|同学|朋友|女士|先生')
NEUTRAL=set('了啊吧呢嘛呀吗啦嗯呃那这个哈哎的呗是呐哦唉噢')
LETTER=re.compile(r"[a-zA-Z]+(?:['’][a-zA-Z]+)*")
NOISE_JOIN=re.compile('(.{2,9})'+r'\1\1')


@dataclass(frozen=True)
class Slot:
    start:int
    end:int
    first:int
    last:int
    quality:float
    covered:int
    strength:float
    uncertain:float=0.


@dataclass(frozen=True)
class Reading:
    text:str
    word:str
    start:int
    end:int
    left:int
    right:int
    votes:int
    major:int
    flanks:int
    lang:int=0


def locations(track,text,pcm,full=False):
    """Predict possible omissions before any new ASR decode.

    Two matching anchors can conceal extra syllables even if the best CTC
    path contains no extra tokens. Measure the spacing and voiced energy
    between the anchors relative to their normal local rate.
    """
    if (not 6<=len(text)<=230 or NOISE.search(text) or LITERAL.search(text) or
            SENSITIVE.search(text)):
        return []
    units,_,pairs=track.hypotheses(text)
    if len(pairs)<5 or len(pairs)<(.43 if full else .61)*len(units):
        return []
    events=track.events
    wave=np.frombuffer(pcm,'<i2')
    levels=None
    found=[]
    for (i,p),(j,q) in zip(pairs,pairs[1:]):
        missing=j-i-1
        if missing>3 or i<1 or j+1>=len(units) or q-p>9:
            continue
        a,b=moment(events[p]),moment(events[q])
        delay=(b-a)/16000
        # A low-confidence anchor next to a weak extra phone often survives
        # training on far-field speech. Use the next firm anchor as a guard.
        compressed=(not missing and q==p+2 and .34<=delay<=.80 and
                    min(events[p].probability,events[q].probability)>=.30 and
                    max(events[p].probability,events[q].probability)>=.85 and
                    events[p+1].probability<.65 and 2<=i and j+2<len(units))
        if (not compressed and delay<(.36 if full else .44)+.055*missing) or delay>3.5:
            continue
        if any(z.phone in (LATIN,-1) or z.number for z in units[i:j+1]) or any(z.phone==LATIN for z in events[p+1:q]):
            continue
        if re.search('[；;。？！?!…：:]' if full else '[，,；;。？！?!…：:]',text[units[i].end:units[j].start]):
            continue
        if levels is None:
            levels=wave[:len(wave)//320*320].reshape(-1,320).astype(float).std(-1)
            peak,floor=np.percentile(levels,[90,10])
            if peak<22:
                return []
        pieces=levels[a//320+3:b//320-2]
        if not len(pieces):
            continue
        activity=float(np.count_nonzero(pieces>max(18.,peak*.062,min(.16*peak,floor*1.26)))/50)
        if activity<(.10 if full else .15)+.05*missing:
            continue
        original=sum(z.probability for z in events[p+1:q])
        reliability=min(events[p].probability,events[q].probability)
        extra=activity-.105*missing-.052*original
        if not full and ((not compressed and reliability<.45) or extra<.145):
            continue
        strength=extra+.11*min(max(0,q-p-1-missing),4)+.04*min(3.,delay)+.05*reliability
        found.append(Slot(a//16,b//16,i+1,j,reliability,q-p-1,round(strength,4),original))
    if not full:
        found=[s for s in found if s.covered==1 and (
            0<s.last-s.first<=2 and s.uncertain<.60 and s.quality>.73 and s.strength>.21
            or s.last==s.first and s.uncertain<.65 and s.quality>=.30 and
            .34<=(s.end-s.start)/1000<=.8 and s.strength>.29)]
    return sorted(found,key=lambda z:-z.strength)[:(20 if full else 3)]


def compressed_anchors(tracks,text,raw):
    """A weak aligned vowel may have absorbed the following consonant.

    Accept a *proposal* only where three shifted clocks recover the same
    extra syllable between the same two words. Its time still comes from the
    unmodified audio. Whole-ASR agreement, local rereads and ablation are
    required later, just as for a slot on the primary CTC path.
    """
    if len(tracks)!=6 or not 7<=len(text)<=124:
        return {}
    u,_,pairs=tracks[0].hypotheses(text)
    if len(pairs)<.68*len(u):
        return {}
    events=tracks[0].events
    # Avoid a second energy scan in the common case.
    first={i+1 for (i,p),(j,q) in zip(pairs,pairs[1:])
           if i>=2 and j==i+1 and q==p+1 and j+2<len(u)
           and .29<=min(events[p].probability,events[q].probability)<.69
           and max(events[p].probability,events[q].probability)>.86
           and 5300<=moment(events[q])-moment(events[p])<=11000}
    if not first:
        return {}
    result={}
    lookup=[dict(t.hypotheses(text)[2]) for t in tracks[1:]]
    for z in locations(tracks[0],text,raw,full=True):
        if (z.first not in first or z.first!=z.last or z.covered or z.strength<.23 or
                not 340<=z.end-z.start<=680 or text[u[z.first-1].end:u[z.first].start]):
            continue
        by_phone=defaultdict(int)
        for tr,path in zip(tracks[1:],lookup):
            p=path.get(z.first-1)
            if p is None or path.get(z.first)!=p+2:
                continue
            left,extra,right=tr.events[p:p+3]
            if min(left.probability,right.probability)>.68 and extra.phone not in (-1,LATIN) and extra.probability>.2:
                by_phone[extra.phone]+=1
        for phone,hits in by_phone.items():
            if hits>=3:
                result[z.first]=(z,phone,hits)
    return result


def adjacent(units,observed,at,begin,end):
    left=right=0
    while left<min(at,begin,12) and units[at-1-left]==observed[begin-1-left]:
        left+=1
    while right<min(len(units)-at,len(observed)-end,12) and units[at+right]==observed[end+right]:
        right+=1
    return left,right


def interval(s,at,n):
    # Remove a narrow center. Never remove the two known flanking syllables.
    d=s.end-s.start
    part=n+s.last-s.first
    a=s.start+round(d*(.5+at-s.first)/(part+1))
    b=s.start+round(d*(.5+at-s.first+n)/(part+1))
    return max(s.start+18,a),min(s.end-18,b)


def readings(track,text,slots,other):
    if not slots or not other:
        return []
    units=track.alphabet.split(text)
    names=[z.value.casefold() for z in units]
    votes=defaultdict(dict)
    for view,tr in enumerate(other):
        if not tr or len(tr)>270 or NOISE.search(tr) or LITERAL.search(tr):
            continue
        heard=track.alphabet.split(tr)
        new=[z.value.casefold() for z in heard]
        if new==names:
            continue
        for kind,l,r,a,b in SequenceMatcher(None,names,new,autojunk=False).get_opcodes():
            if kind!='insert' or l!=r or not 1<=b-a<=9 or not 0<l<len(units):
                continue
            left,right=adjacent(names,new,l,a,b)
            if left+right<5 or min(left,right)<1:
                continue
            word=tr[heard[a].start:heard[b-1].end]
            if not HAN.fullmatch(word) or (FILL.fullmatch(word) and word!='什么') or set(word)<=NEUTRAL:
                continue
            if false_start(''.join(names[:l]),word,''.join(names[l:])):
                continue
            for slot in slots:
                if not slot.first<=l<=slot.last:
                    continue
                start,end=interval(slot,l,len(word))
                if end-start<max(72*len(word),100) or end-start>max(800,395*len(word)):
                    continue
                at=units[l].start
                if text[units[l-1].end:at].strip('，, '):
                    continue
                output=text[:at]+word+text[at:]
                if any(m[0] not in clean(text) for m in REPEATED.finditer(clean(output))) or NOISE.search(output):
                    continue
                votes[(output,word,start,end,l)][view]=(min(left,right),left+right)
    pool=[]
    for (output,word,start,end,at),sources in votes.items():
        rank,count=max(sources.values())
        pool.append(Reading(output,word,start,end,at,at,len(sources),rank,count))
    return sorted(pool,key=lambda c:(c.votes,c.major,c.flanks,len(c.word)),reverse=True)


def sensitive(text,units,c):
    left,right=units[c.left-1].end,units[c.right].start
    x,y=clean(text),clean(c.text)
    a=len(clean(text[:left]))
    if (len(c.word)<2 or CHANGE.search(c.word) or UNCERTAIN.search(c.word) or
            risk(x,y,a,a,c.word) or c.word in x or SENSITIVE.search(c.text) or
            NAME_BEFORE.search(text[max(0,left-4):left]) or NAME_AFTER.match(text[right:right+6])):
        return True
    return False


def surrounding(raw,c):
    wave=np.frombuffer(raw,'<i2')
    for l,r,speed,pad in [(970,970,1.,3072),(1660,1510,.936,1920),(590,620,.89,3424)]:
        a=max(0,16*(c.start-l))
        b=min(len(wave),16*(c.end+r))
        v=waveform(wave[a:b],speed,pad)
        if v is not None and len(v)>=7680:
            yield v

def leading(track,text):
    """An English first word preceded by multiple confident Mandarin syllables."""
    if not 6<=len(text)<=150 or literal(text) or SENSITIVE.search(text) or NOISE.search(text):
        return False
    chunk=track.alphabet.split(text)
    if len(chunk)<3 or chunk[0].phone!=LATIN or chunk[1].phone!=LATIN:
        return False
    n=next((i for i,z in enumerate(track.events) if z.phone==LATIN),0)
    if not 3<=n<=18 or len(track.events)-n<2:
        return False
    return (sum(e.probability for e in track.events[:n])>.70*n and
            all(e.phone==LATIN for e in track.events[n:n+2]))


def head(track,text,observed):
    """Require a shared complete suffix and an unconstrained decode containing the prefix."""
    from switchback19 import LINKS,ZHNEG,BLOCK
    if not leading(track,text) or len(observed)<5:
        return
    alpha=track.alphabet
    units=alpha.split(text)
    names=[z.value.casefold() for z in units]
    stop=next(i for i,z in enumerate(track.events) if z.phone==LATIN)
    votes=defaultdict(dict)
    for view,s in enumerate(observed):
        if not s or literal(s) or NOISE.search(s):
            continue
        words=alpha.split(s)
        i=next((k for k,z in enumerate(words) if z.phone==LATIN),0)
        if not 3<=i<=17 or any(z.phone<=0 or z.number for z in words[:i]) or abs(stop-i)>1:
            continue
        rest=[z.value.casefold() for z in words[i:]]
        skip=len(names)-len(rest)
        if skip not in (0,1) or names[skip:]!=rest or skip and names[0] not in LINKS:
            continue
        if len(rest)<3 or sum(s.phone==LATIN for s in words[i:])<2:
            continue
        word=''.join(z.value for z in words[:i])
        if (BLOCK.search(word) or SENSITIVE.search(word) or UNCERTAIN.search(word) or ZHNEG.search(word) or
                NAME_BEFORE.search(word) or NAME_AFTER.search(word) or FILL.fullmatch(word)):
            continue
        agree=[z.probability for z,v in zip(track.events[:stop],words[:i]) if z.phone in v.alternatives]
        if len(agree)<max(3,i-1) or sum(agree)<.82*len(agree):
            continue
        t=s[:words[i].start]
        if not re.fullmatch('[一-鿿，,。；;！？?! .]+',t):
            continue
        if not t[-1].isspace() and HAN.fullmatch(t[-1]):
            t+=' '
        votes[(word,skip)][view]=t+text[units[skip].start:]
    ok=[k for k,v in votes.items() if len(v)>=3 and any(j<2 for j in v)]
    if len(ok)!=1:
        return
    word,skip=ok[0]
    group=votes[ok[0]]
    next_time=moment(track.events[stop])//16
    end=min(next_time-45,moment(track.events[min(stop,len(word))-1])//16+125)
    out=next(iter(group.values()))
    if end<220 or end>4800 or out==text:
        return
    return Reading(out,word,0,end,0,skip,len(group),0,len(names)-skip,1)


def evaluate(editor,recognizer,track,text,raw,claim,full=False):
    """Only a word supported by both the sound and independent redecodes may be added."""
    start,end=claim.start,claim.end
    segment=[max(0,start-160),min(len(raw)//32,end+200)]
    n=len(claim.word)
    info=dict(agreement=claim.votes,reviewMs=segment,multi=int(n>=2),attribution=1)
    if claim.lang:
        info['prefix']=1
    else:
        units=track.alphabet.split(text)
        at=units[claim.left].start
        left=clean(text[:at])
        right=clean(text[at:])
        if claim.major<2 or claim.flanks<7 or n==1 and claim.votes<2:
            return
        # Recognition and confidence comparisons see the waveform alone.
        support=0
        for v in surrounding(raw,claim):
            rendered=clean(recognizer.decode(v))
            support+=int(left[-2:]+claim.word+right[:2] in rendered)
        info.update(focused=support,windows=3)
        if support<2 or claim.votes==1 and support<3 or n==1 and support<3:
            return
    proof=editor.attribution(recognizer.models,raw,text,claim.text,start,end)
    if proof is None:
        return text,dict(info,manual=1,incompleteCheck=1)
    normal,slow,fast,muted,inset=proof
    median=sorted(proof[:3])[1]
    lift=normal-max(muted,inset)
    info.update(languageScore=normal,maskedDrop=round(lift,3))
    if claim.lang:
        if min(normal,slow,fast)<10. or lift<15.:
            return
        if claim.right:
            return claim.text,dict(info,spokenLanguage=1,spokenCharacters=n)
        return claim.text,dict(info,accepted=1,added=n)
    if median<.3 or normal<-.95 or min(muted,inset)>-3.5:
        return
    if (lift>=4.0 and max(muted,inset)<=-3.8 and median>=.4 and min(slow,fast)>.05
            and claim.votes==2 and not sensitive(text,units,claim)):
        return claim.text,dict(info,accepted=1,added=n)
    # Single-character omissions can change negation and speaker identity.
    if normal-min(muted,inset)>5. and (full or claim.votes==2 and lift>=3.):
        return text,dict(info,manual=1)

