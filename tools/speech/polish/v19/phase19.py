"""Move the acoustic analysis boundaries to recover short, low-energy syllables.

Only acoustic models see the wave. Local agreement and the counterfactual
score are separate steps; a shifted frame can start a review, never an edit.
"""
from collections import defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import numpy as np
from alignment19 import LATIN
from audio18 import clean,HAN,NOISE,CRITICAL
from edges19 import clean_wave
from listen19 import moment,waveform
from support19 import SENSITIVE,UNCERTAIN,REPEATED,FILL,false_start
from switchback19 import literal
from bridge19 import risk

PHASES=((1.,2208,False),(.913,6304,False),(1.031,1824,True),(.947,2400,False),(1.,8960,False))
ORIGINAL=(1.,0,False)


@dataclass(frozen=True)
class Run:
    left:int
    right:int
    start:int
    end:int
    phones:tuple
    confidence:float
    weakest:float
    view:int
    flanks:int


@dataclass(frozen=True)
class Spot:
    left:int
    right:int
    start:int
    end:int
    runs:tuple
    score:float
    count:int


def audio_views(pcm,plans=PHASES):
    wave=np.frombuffer(pcm,'<i2')
    filtered=None
    for speed,pad,denoise in plans:
        if denoise and filtered is None:
            filtered=clean_wave(wave)
        v=waveform(filtered if denoise else wave,speed,pad)
        if v is None:
            return
        yield v


def eligible(track,text,pcm,full=False):
    if (not 5<=len(text)<=150 or not 32000*.8<=len(pcm)<=32000*19.9
            or literal(text) or NOISE.search(text) or SENSITIVE.search(text)):
        return False
    units,_,pairs=track.hypotheses(text)
    if not (4<=len(units)<=110 and len(pairs)>=4 and len(pairs)>=.50*len(units)):
        return False
    if sum(z.phone==LATIN or z.number for z in units)>.16*len(units):
        return False
    # More than one unexplained phone or a very fast phrase may conceal a
    # short contraction. An utterance with a fully matched path is cheap.
    return (full or len(units)-len(pairs)>=2 or len(track.events)-len(pairs)>=2 or
            units[-1].value=='呃' or len(units)*32000>5.2*len(pcm))


def paths(t,text,plan,view,ms):
    u,_,matches=t.hypotheses(text)
    if len(matches)<4 or len(matches)<.51*len(u):
        return
    speed,pad,_=plan
    events=t.events
    def clock(k):
        return max(0,min(ms,round((moment(events[k])-pad)*speed/16)))
    anchors=[(-1,-1),*matches,(len(u),len(events))]
    for h,((a,b),(r,v)) in enumerate(zip(anchors,anchors[1:])):
        left=a+1
        # Keep a single mismatched or merged phone near the seam.
        if v-b<=r-a or v-b<3 or v-b>12 or r-left>2:
            continue
        if any(k.number or k.phone<=0 or k.phone==LATIN for k in u[max(0,a):r+1]):
            continue
        segment=events[b+1:v]
        if any(e.phone==LATIN for e in segment):
            continue
        lcount=rcount=0
        for i,j in reversed(matches[:h]):
            if i!=a-lcount or j!=b-lcount:
                break
            lcount+=1
        for i,j in matches[h:]:
            if i!=r+rcount or j!=v+rcount:
                break
            rcount+=1
        if lcount+rcount<3:
            continue
        avg=sum(e.probability for e in segment)/len(segment)
        if avg<.39:
            continue
        onset,offset=clock(b+1),clock(v-1)
        start=0 if b<0 else max(clock(b)+24,onset-88)
        end=ms if v==len(events) else min(clock(v)-23,offset+119)
        if not 86<=end-start<=4400:
            continue
        yield Run(left,r,start,end,tuple(e.phone for e in segment),round(avg,4),
                  round(min(e.probability for e in segment),4),view,lcount+rcount)


def locate(text,ms,tracks,plans=PHASES):
    traces=[]
    for j,(t,plan) in enumerate(zip(tracks,(ORIGINAL,*plans),strict=True)):
        traces.extend(paths(t,text,plan,j,ms))
    groups=[]
    for r in sorted(traces,key=lambda k:-k.confidence):
        for items in groups:
            lead=items[0]
            if (max(lead.left,r.left)<=min(lead.right,r.right)+1 and
                    min(r.end,lead.end)-max(r.start,lead.start)>min(r.end-r.start,lead.end-lead.start)*.40):
                items.append(r)
                break
        else:
            groups.append([r])
    result=[]
    for group in groups:
        counts=defaultdict(set)
        for r in group:
            for pair in zip(r.phones,r.phones[1:]):
                counts[pair].add(r.view)
        count=max(map(len,counts.values()))
        peak=group[0]
        score=count+.41*peak.confidence+.23*peak.weakest+.02*min(peak.flanks,10)
        result.append(Spot(min(x.left for x in group),max(x.right for x in group),
                    peak.start,peak.end,tuple(group),round(score,4),count))
    return sorted(result,key=lambda k:-k.score)

def groups(tracks,text,pcm,plans=PHASES,full=False):
    """Filter *before* any full or local reread of the audio."""
    units=tracks[0].alphabet.split(text)
    ms=len(pcm)//32
    shortlist=[]
    for z in locate(text,ms,tracks,plans):
        best=z.runs[0]
        if z.right-z.left>3 or z.end-z.start>3600:
            continue
        if z.left and z.right<len(units) and re.search(r'[。！？?!；;\n]',text[units[z.left-1].end:units[z.right].start]):
            continue
        if all(len(set(v.phones))<=1 for v in z.runs):
            continue
        if not full:
            weak_tail=z.right==len(units) and units[-1].value=='呃' and any(len(k.phones)>=3 for k in z.runs)
            strong=best.confidence>=.9 and best.weakest>=.8 and best.flanks>=3
            if z.count<2 and not weak_tail and not strong and not (
                    best.confidence>=.85 and best.weakest>=.57 and best.flanks>=4):
                continue
            if best.confidence<.56 and (z.count<2 or ms*5.4>1000*len(units)):
                continue
            if z.count<3 and best.flanks<4 and not weak_tail and not strong:
                continue
        shortlist.append(z)
    return shortlist[:5]


@dataclass(frozen=True)
class Option:
    proposed:str
    word:str
    left:int
    right:int
    start:int
    end:int
    observed:int
    support:int
    strength:float
    matched:int
    anchors:int
    caution:bool
    trailing:bool
    compare_left:str
    compare_right:str


def agreement(zone,sequence):
    hits=[]
    for p in zone.runs:
        for i in range(len(p.phones)-len(sequence)+1):
            if all(code in u.alternatives for code,u in zip(p.phones[i:i+len(sequence)],sequence)):
                hits.append(p)
                break
    return hits


def claims(track,text,zones,rechecks):
    units=track.alphabet.split(text)
    old=[u.value.casefold() for u in units]
    seen=defaultdict(dict)
    for view,s in enumerate(rechecks):
        if not s or s==text or len(s)>240 or literal(s) or NOISE.search(s):
            continue
        new=track.alphabet.split(s)
        seq=[v.value.casefold() for v in new]
        for kind,i,j,a,b in SequenceMatcher(None,old,seq,autojunk=False).get_opcodes():
            if kind not in ('insert','replace') or not 2<=b-a<=10 or b-a<=j-i:
                continue
            trailing=(j==len(units) and i==j-1 and old[-1]=='呃')
            if i!=j and not trailing:
                continue
            word=s[new[a].start:new[b-1].end]
            if (not HAN.fullmatch(word) or FILL.fullmatch(word) or word in clean(text)
                    or len(set(word))==1):
                continue
            left,right=''.join(old[:i]),''.join(old[j:])
            if false_start(left,word,right) or not (left or right):
                continue
            if min(len(left),len(right)) and set(word)<=set('啊哦嗯呃吧那个这的还那然后就是嘛哈'):
                continue
            l=r=0
            while l<min(i,a,15) and old[i-1-l]==seq[a-1-l]:
                l+=1
            while r<min(len(old)-j,len(seq)-b,15) and old[j+r]==seq[b+r]:
                r+=1
            if (i and l<1) or (j<len(old) and r<1) or l+r<5:
                continue
            for m,z in enumerate(zones):
                if not z.left-1<=i<=z.right+1 or j<z.left-1:
                    continue
                hits=agreement(z,new[a:b])
                if not hits:
                    continue
                timing=max(hits,key=lambda p:p.confidence)
                if timing.end-timing.start<56*len(word) or timing.end-timing.start>540*len(word)+280:
                    continue
                start=units[i-1].end if i else units[0].start
                stop=units[j].start if j<len(units) else units[-1].end
                seam=text[start:stop]
                if (trailing and not re.fullmatch(r'[，、, ]*呃',seam) or
                        not trailing and not re.fullmatch(r'[，、, ]*',seam)):
                    continue
                before=s[new[a-1].end:new[a].start] if a else ''
                # Keep punctuation from the draft. The independent ASR reading
                # decides which side of the existing comma to put the word on.
                if not trailing:
                    start=stop=stop if '，' in before or ',' in before else start
                rendered=text[:start]+word+text[stop:]
                if any(p[0] not in clean(text) for p in REPEATED.finditer(clean(rendered))):
                    continue
                if (NOISE.search(rendered) or literal(rendered) or SENSITIVE.search(rendered)
                        or SENSITIVE.search(text)):
                    continue
                x=clean(text)
                pos=len(clean(text[:start]))
                guarded=bool(risk(x,clean(rendered),pos,pos+j-i,word) or UNCERTAIN.search(word))
                key=(m,i,j,word)
                seen[key][view]=(rendered,l+r,hits,timing,guarded,left,right,trailing)
    for (zone,i,j,word),pieces in seen.items():
        rendered,anchors,hits,p,guarded,left,right,trailing=max(pieces.values(),key=lambda v:v[1])
        yield Option(rendered,word,i,j,p.start,p.end,len(pieces),len(hits),p.confidence,
                     zones[zone].count,anchors,guarded,trailing,left,right)


def focused(raw,c):
    source=np.frombuffer(raw,'<i2')
    for l,r,rate,denoise,pad in [(880,900,.956,False,2624),(1200,1190,1.,True,4200),
                                (1360,1370,.925,False,6528),(330,320,1.,False,3980),
                                (2150,2270,1.035,True,880),(1510,1650,1.,False,2880)]:
        clip=source[max(0,(c.start-l)*16):min(len(source),(c.end+r)*16)]
        if len(clip)<1720:
            continue
        wave=waveform(clean_wave(clip) if denoise else clip,rate,pad)
        if wave is not None:
            yield wave

def fading(track,text,pcm):
    """Unexplained sound at the end, without enough phones to assert a word."""
    from edges19 import voiced
    units,_,pairs=track.hypotheses(text)
    if not 5<=len(units)<=52 or len(pairs)<.69*len(units) or not pairs:
        return
    i,k=pairs[-1]
    unmatched=len(units)-i-1
    if not 1<=unmatched<=3 or len(track.events)-k-1>=unmatched:
        return
    if any(unit.number or unit.phone in (LATIN,-1) for unit in units[i:]):
        return
    start=moment(track.events[k])//16
    end=len(pcm)//32
    if not 655+unmatched*135<=end-start<=3050:
        return
    clip=np.frombuffer(pcm,'<i2')[16*(start+130):]
    if voiced(clip)<.12+unmatched*.06:
        return
    return start,end,unmatched


def fade_claim(text,rechecks,zone):
    if not zone or len(rechecks)!=2:
        return
    x=clean(text)
    a,b=map(clean,rechecks)
    if not a.startswith(x) or a!=b or not 2<=len(a)-len(x)<=7:
        return
    word=a[len(x):]
    if (not HAN.fullmatch(word) or word in x or FILL.fullmatch(word)
            or false_start(x,word,'') or NOISE.search(a) or literal(a)):
        return
    begin,end,n=zone
    loc=begin+round((end-begin)*(n+.5)/(n+.5+len(word)))
    if end-loc<.085*1000*len(word):
        return
    stop=next((m.end() for m in reversed(list(re.finditer(r'[一-鿿]',text)))),None)
    if stop is None or text[stop:].strip('，。 、,!.?！？'):
        return
    return Option(text[:stop]+word+text[stop:],word,len(x),len(x),loc,end,2,0,0.,0,len(x),True,False,x,'')


def alternate_tail(track,target):
    """Allow one competing phone in the last aligned run, only for a tail.
    Use the probability at the *same frame*, never the best anywhere in the crop.
    """
    n=len(target)
    if not 3<=n<=6 or len(track.events)<n:
        return False
    run=track.events[-n:]
    if sum(e.phone not in t.alternatives for e,t in zip(run,target))!=1:
        return False
    p=[max([0.]+[float(np.exp(track.logp[e.frame,k])) for k in t.alternatives if k>0])
       for e,t in zip(run,target)]
    return min(p)>=.15 and sum(p)>=.42*n and all(
        prob>=.50*e.probability for prob,e in zip(p,run))


def confirm(track,raw,candidate,recognizer,inspect):
    """A lexical addition has to be part of the same spoken phrase.

    Crops must confirm the neighboring draft on both sides. Hearing the
    isolated word is insufficient, especially with a second speaker.
    """
    c=candidate
    left,right=c.compare_left,c.compare_right
    if c.anchors<5 or min(len(left),len(right))==1:
        return
    if c.trailing and (len(c.word)<3 or c.strength<.71):
        return
    near=left[-2:]+c.word+right[:2]
    wide=left[-4:]+c.word+right[:3]
    edge=left[-1:]+c.word+right[:1]
    core_hits=near_hits=wide_hits=phones=windows=alternates=0
    for part in focused(raw,c):
        windows+=1
        heard=clean(recognizer.decode(part)).casefold()
        if edge not in heard:
            continue
        core_hits+=1
        near_hits+=int(near in heard)
        wide_hits+=int(wide in heard)
        sounds=inspect(part)
        if sounds is not None:
            target=track.alphabet.split(c.word)
            for i in range(len(sounds.events)-len(target)+1):
                excerpt=sounds.events[i:i+len(target)]
                if (all(e.phone in v.alternatives for e,v in zip(excerpt,target)) and
                        sum(e.probability for e in excerpt)>=.54*len(target)):
                    phones+=1
                    break
            else:
                if c.trailing and alternate_tail(sounds,target):
                    alternates+=1
    # A weak end may yield two vowels collapsed into one frame. For an
    # otherwise strong tail, ask for a complete phone sequence on two
    # additional time bases. Keep all the normal pause and risk vetoes.
    recovered=0
    if (c.trailing and not c.caution and not phones and not alternates and
            c.strength>=.80 and c.support and core_hits>=4 and near_hits>=3 and wide_hits>=2):
        import tempo19
        clip=raw[max(0,(c.start-1240)*32):]
        target=track.alphabet.split(c.word)
        if 3<=len(target)<=6 and 32000<=len(clip)<=160000:
            for plan in (audio_views(clip),tempo19.elastic(clip)):
                ok=False
                for part in plan:
                    sounds=inspect(part)
                    if sounds is None or len(sounds.events)<len(target):
                        continue
                    tail=sounds.events[-len(target):]
                    if not all(e.phone in u.alternatives and e.probability>=.62
                               for e,u in zip(tail,target)):
                        continue
                    windows+=1
                    if clean(recognizer.decode(part)).casefold().endswith(wide):
                        ok=True
                        break
                if not ok:
                    break
                recovered+=1
    if recovered==2:
        phones+=recovered
    return dict(tailProof=recovered,alternateTails=alternates,focused=near_hits,coreHits=core_hits,nearSequence=wide_hits,focusedPhones=phones,windows=windows,
                phaseVotes=c.support,phaseStrength=c.strength,agreement=c.observed,
                multi=1,phaseClaim=1,reviewMs=[max(0,c.start-145),min(len(raw)//32,c.end+210)])

def assess(editor,text,raw,track,recognizer,c,inspect,*,allow_soft=False):
    evidence=confirm(track,raw,c,recognizer,inspect)
    if not evidence:
        return
    core=evidence['coreHits']
    hit=evidence['focused']
    sound=evidence['focusedPhones']
    if not hit and core<3 or c.support and core<2:
        return
    if not c.support and (hit<1 or c.observed<2):
        return
    neutral=text
    if c.trailing:
        # Score the alternative against stopping, too. Removing final audio
        # often disfavors a hesitation more than it disfavors a completion.
        neutral=re.sub(r'[，、, ]*呃(?=[。？！.?! ]*$)','',text)
        if neutral==text:
            return
    scores=editor.attribution(recognizer.models,raw,text,c.proposed,c.start,c.end,phases=True,neutral=neutral)
    if not scores:
        return text,dict(evidence,manual=1,incompleteCheck=1)
    wins,masked,original,offset=scores
    # The same phrase should lose its likelihood advantage specifically when
    # we remove its sound, not when we change the starting frame of the audio.
    gain=np.subtract(wins,masked)
    lift=float(np.median(gain))
    credible=sum(v>0 for v in wins)
    anchored=sum(p>=6 and m<-4. for p,m in zip(gain,masked))
    evidence.update(attribution=1,phaseConfirm=credible,maskedDrop=round(lift,3),
                    phaseAnchored=anchored,languageScore=round(float(np.median(wins)),3))
    local=len(offset)==len(wins)
    if local:
        evidence['specific']=round(float(np.median(offset)),3)
        evidence['spatialVotes']=int(np.sum(np.asarray(offset)>2.))
    if lift<4. or credible<2 or anchored<2 or max(wins)<.5:
        return
    supported_tail=(c.trailing and evidence['alternateTails'] and core>=4 and hit>=3
                    and evidence['nearSequence']>=2 and c.strength>=.80 and anchored>=5
                    and credible>=5 and lift>=16. and np.median(wins)>2.)
    if not c.caution and c.anchors>=7 and hit>=2 and evidence['nearSequence'] and (sound>=1 or supported_tail):
        independent=(c.support>=2 or c.observed>=2 or sound>=2 or c.trailing and c.strength>=.80)
        enough=(credible>=3 and anchored>=4 and lift>=8. and min(wins)>-6.
                and min(original)>-10. and np.median(original)>-1.)
        if (local and c.support>=2 and len(c.word)<=4 and len(c.compare_left)>=3 and len(c.compare_right)>=3
                and c.anchors>=9 and c.left==c.right and not c.trailing and core>=2
                and anchored>=5 and lift>=12. and credible>=2 and min(wins)>-7.
                and np.median(wins)>-1.8 and evidence['specific']>=5. and evidence['spatialVotes']>=5):
            # For compressed syllables the absolute phrase score may be weak,
            # but the target must consistently beat the mean of nearby controls.
            enough=True
            evidence['localContrast']=1
        if c.trailing:
            enough=(enough and c.compare_left and len(c.word)>=3 and credible>=5
                    and lift>=14. and np.median(original)>1. and core>=3)
        if c.support and independent and enough:
            return c.proposed,dict(evidence,accepted=1,tail=int(c.trailing),
                                   added=len(c.word)-(c.right-c.left),phasePatch=1)
    if allow_soft and local and not c.caution:
        from linking19 import reduced,isolated_ending
        extra=None
        if (min(wins)<-8. and anchored==6 and credible>=4 and evidence['nearSequence']>=3
                and hit>=3 and evidence.get('spatialVotes')==6):
            extra=isolated_ending(editor,recognizer,track,raw,c,scores)
        if reduced(text,c,evidence,offset,wins,original,gain,ending=extra):
            if extra:
                evidence.update(extra)
            return c.proposed,dict(evidence,accepted=1,added=len(c.word),phasePatch=1,
                                   reducedConnector=1,detected=1,possibleMulti=1)
    if (credible>=3 and anchored>=3 and (hit>=2 or sound>=2 or not c.support)
            and (core>=2 or c.observed>=2)):
        return text,dict(evidence,manual=1,phaseReview=1)




