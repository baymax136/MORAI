"""Recover a reduced discourse marker before a pause.

A clipped phrase can be a better discriminator than an entire turn, e.g.
when a speaker restarts with the same sound after a long pause. Every
proposal originates in a free decode. No text is passed to those decodes.
A full-turn comparison, the short version and a test of the final syllable
must independently clear their vetoes. All timings are on the input clock.
"""
from dataclasses import dataclass
import re
import numpy as np

from audio18 import clean, CRITICAL, NAME_BEFORE, NAME_AFTER
from quorum19 import OPEN, RISK, LIMIT, SCOPE, PROTECTED, SENSITIVE, ENTITY, LITERAL, NOISE
from coalesce19 import SPOKEN
from listen19 import moment, waveform
from phase19 import ORIGINAL, PHASES, audio_views
from seams19 import gain
from edges19 import clean_wave

# A narrow class of connective/filler readings. Never infer these from a gap
# alone. Exclude content words, polarity, people, quantities and instructions.
CONNECTIVE=re.compile(r'就是(?:说|说呢|呢|这个|那个)?|也就是(?:说)?|也是|比如(?:说)?|这么说|这个|那个|然后(?:呢)?|的话')
DANGEROUS=re.compile(r'只能|只好|才会|命令|听错|是否|好像|可能|故意|专门|念成|肯定|更正|绝对|一定|[未不没禁止莫勿别肯拒否无]'
                     r'|先后|对比|朗读|举例|条件|承诺|大概|大约|重新|假设|求证|必须|决定|争议|声明|辟谣')
RHOTIC=re.compile(r'[边头块处点会]儿$')
READS=((1370,10,1.,0,3040),(980,65,.88,1,5312),(2350,160,.969,2,2272),
       (540,10,.916,0,1600),(90,1200,1.,2,5184),(10,2010,.897,1,3648),
       (150,610,1.,0,4736),(70,1370,.962,3,7120))


@dataclass(frozen=True)
class Trial:
    word:str
    prev:str
    lead:str
    tail:str
    value:str
    begin:int
    end:int
    rhotic:bool


def propose(text,x,track,spot,j,heard,local):
    i,k=spot.left,spot.right
    if (j!=i or not 0<=k-i<=1 or i<3 or k+3>len(x) or not 740<=spot.stop-spot.start<=3450
            or spot.concurrent>.18 or spot.certainty<.80 or len(heard)!=2 or len(local)!=8
            or not all(OPEN.fullmatch(s) for s in (text,*heard))
            or any(t.search(text) for t in (RISK,LIMIT,SCOPE,SENSITIVE,LITERAL,NOISE,SPOKEN))):
        return
    zone=x[i-3:k+3]
    if (any(p.search(zone) for p in (ENTITY,PROTECTED,DANGEROUS))
            or NAME_BEFORE.search(x[max(0,i-6):i]) or NAME_AFTER.match(x[k:k+6])
            or x.count(x[i-2:k+2])!=1):
        return
    units,_,pairs=track.hypotheses(text)
    if len(units)!=len(x) or len(pairs)<.73*len(x) or len(x)>90:
        return
    a=units[i-1].end
    b=units[k].start
    prev=x[i:k]
    if text[a:b]!=prev or (prev and (CRITICAL.search(prev) or prev in '能要想可该请还只先再更停买卖给留发走取开关借交放')):
        return
    rhotic=bool(RHOTIC.search(x[:i]))
    # Allow a reading without the rhotic *only for querying*. The emitted
    # spelling, all controls, and the full-utterance comparison retain 儿.
    if rhotic and i<4:
        return
    lead=x[i-3-int(rhotic):i-int(rhotic)]
    tail=x[k:k+3]
    def normalize(s):
        z=clean(s)
        return z.replace(lead[-2:]+'儿',lead[-2:]) if rhotic else z
    whole=[normalize(s) for s in heard]
    reads=[normalize(s) for s in local if not NOISE.search(s)]
    if len(reads)<6:
        return
    prefixes=[]
    for y in whole:
        if y.count(lead)!=1 or y.count(tail)!=1:
            continue
        l=y.index(lead)+len(lead)
        r=y.index(tail)
        if l<r<=l+4 and y[l:r]!=prev:
            prefixes.append(y[l:r])
    if len(set(prefixes))!=1 or len(prefixes[0])<2:
        return
    stem=prefixes[0]
    if prev:
        # A substitution needs two complete whole-recording prefixes and
        # independent, locally anchored free decodes with the full ending.
        if len(prefixes)!=2:
            return
        evidence=[]
        for z in reads:
            if z.count(lead[-1]+stem)==1:
                after=z.split(lead[-1]+stem)[1]
                # A cut can expose just the first syllable following the
                # pause. It is not a conflicting ending of the earlier word.
                if len(after)==1 and track.alphabet.phones(after)==track.alphabet.phones(tail[0]):
                    continue
                if len(after)==1 or len(after)>2 and after[1:3]==tail[:2]:
                    evidence.append(stem+after[0])
        if len(evidence)<3 or len(set(evidence))!=1:
            return
        word=evidence[0]
        if not any(lead[-2:]+word+tail[:2] in s for s in reads):
            return
    else:
        # A repeated opening syllable must be present at *both* times.
        word=stem
        part=lead[-2:]+word[0]+tail[:2]
        if word[0]!=tail[0] or sum(part in s for s in reads)<3:
            return
    y=x[:i]+word+x[k:]
    if (not CONNECTIVE.fullmatch(word) or DANGEROUS.search(word) or len(word)-len(prev)<2
            or prev and prev in word or word[-1]==tail[0] or word[0]==lead[-1]
            or any(p.search(y) for p in (RISK,SENSITIVE,NOISE)) or CRITICAL.findall(x)!=CRITICAL.findall(y)
            or lead+word in x or len(set(word))!=len(word)):
        return
    out=text[:a]+word+'，'+text[b:]
    if clean(out)==y:
        return Trial(word,prev,lead,tail,out,a,b,rhotic)


def local_proof(editor,rec,pcm,spot,z,trace):
    start=max(spot.center-580,spot.start)
    stop=min(spot.center+610,spot.stop)
    src=np.frombuffer(pcm,'<i2')
    views=[]
    utterances=[]
    for j,(l,r,speed,fx,pad) in enumerate(READS):
        signal=src[max(0,(start-l)*16):(stop+r)*16]
        if len(signal)<1760:
            return
        if fx&1:
            signal=clean_wave(signal)
        if fx&2:
            signal=gain(signal)
        wav=waveform(signal,speed,pad)
        if not wav or len(wav)<9600 or wav in views:
            return
        views.append(wav)
        text=rec.mandarin(wav) if j%3 else rec.decode(wav)
        trace['windows']=trace.get('windows',0)+1
        if NOISE.search(text):
            return
        utterances.append(clean(text))
    head=utterances[:4]
    if (not all(s.endswith(z.word) and s.count(z.word)==1 for s in head)
            or sum(s.endswith(z.lead[-1]+z.word) for s in head)<3
            or sum(s.endswith(z.lead+z.word) for s in head)<2
            or not any(z.word in s for s in utterances[4:])):
        return
    # Require full, contiguous pronunciation on two isolated *acoustic*
    # paths as well. Prefix and suffix from different crops cannot add up.
    phones=editor.shifted(rec.models,views)
    if len(phones)!=len(views):
        return
    confirmed=0
    for t in phones:
        target=t.alphabet.phones(z.word)
        sequence=tuple(e.phone for e in t.events)
        found=[i for i in range(len(sequence)) if sequence[i:i+len(target)]==target]
        if len(found)==1:
            confirmed+=1
    if confirmed>=2:
        return sum(z.word in s for s in utterances),confirmed


def timing(tracks,spot,z,text):
    x,y=clean(text),clean(z.value)
    i,k=spot.left,spot.right
    alpha=tracks[0].alphabet
    pattern=alpha.phones(z.word)
    old=alpha.phones(z.prev)
    if -1 in pattern or len(pattern)!=len(z.word):
        return
    times=[]
    last=[]
    flank_risk=[]
    gains=[]
    origins=[]
    for q,(speed,pad,_) in zip(tracks,(ORIGINAL,*PHASES),strict=True):
        side=getattr(q,'simultaneous',None)
        low,high=q.likelihood(x),q.likelihood(y)
        if low is None or high is None or side is None:
            return
        gains.append(high-low)
        def ms(v):
            return round((moment(v)-pad)*speed/16)
        p=dict(q.hypotheses(text)[2])
        if not all(v in p for v in (i-1,k,k+1)):
            return
        a,b=p[i-1],p[k]
        anchors=q.events[a],q.events[b]
        if (min(t.probability for t in anchors)<.62 or abs(ms(anchors[1])-spot.stop)>155
                or abs(ms(anchors[0])-spot.start)>155):
            return
        events=q.events[a+1:b]
        if not events or len(events)>len(pattern) or any(t.phone in old for t in events):
            return
        # Attribute another voice to this *syllable*, not to a distant part
        # of the pause. The original-view veto covers the entire interval.
        # Peaks at or above a disputed syllable veto on any clock. For
        # isolated fluctuations on a flank require agreement across views.
        flank_risk.append(float(np.max(side[max(0,events[0].frame-2):events[-1].frame+3,:2])))
        if any(float(np.max(side[t.frame,:2]))>.25 for t in events):
            return
        if events[0].phone!=pattern[0] or events[0].probability<.38:
            return
        if not z.prev and (anchors[1].phone!=pattern[0] or len(events)!=1):
            return
        times.append(ms(events[0]))
        last.append(ms(events[-1]) if events[-1].phone==pattern[-1] else None)
        if not origins:
            first=i-3-int(z.rhotic)
            if any(j not in p for j in range(first,i)) or a-p[first]!=i-1-first:
                return
            origins.append(ms(q.events[p[first]]))
    end=[v for v in last if v is not None]
    if (not np.isfinite(flank_risk).all() or max(flank_risk)>.38
            or sum(r>.19 for r in flank_risk)>1):
        return
    if (not np.isfinite(gains).all() or min(gains)<(.05 if not z.prev else 2.)
            or np.median(gains)<(1. if not z.prev else 4.) or max(times)-min(times)>150
            or abs(spot.center-times[0])>240):
        return
    if z.prev and (len(end)<3 or last[0] is None or max(end)-min(end)>135):
        return
    first=times[0]
    final=last[0] if z.prev else first
    if not 0<=final-first<=330 or spot.stop-final<625:
        return
    # Center masks on the same speech in both recordings. On all six
    # time bases they move with the recording. Include the trailing release.
    lo=first-160
    hi=final+(160 if z.prev else 360)
    left=max(0,origins[0]-240)
    right=min(spot.stop-175,hi+360)
    if lo-left<380 or hi+165>right or right-left>4170 or hi-lo>650:
        return
    return lo,hi,left,right


def proof(editor,rec,raw,old,new,a,b):
    test=editor.attribution(rec.models,raw,old,new,a,b,phases=True)
    if not test or any(len(v)!=6 for v in test[:3]):
        return
    wins,muted,_,side=test
    if not np.isfinite(wins+muted+side).all():
        return
    return (sum(v>0 for v in wins),float(np.median(wins)),
            float(np.median(np.subtract(wins,muted))),float(np.median(side)) if len(side)==6 else None)


def verify(editor,rec,track,text,pcm,spot,j,heard,reads,tracks,trace):
    if not callable(getattr(rec,'mandarin',None)):
        return
    z=propose(text,clean(text),track,spot,j,heard,reads)
    if not z:
        return
    if not tracks:
        clips=list(audio_views(pcm))
        if len(clips)!=len(PHASES):
            return
        tracks=[track,*editor.shifted(rec.models,clips)]
    if len(tracks)!=len(PHASES)+1:
        return
    times=timing(tracks,spot,z,text)
    if not times:
        return
    support=local_proof(editor,rec,pcm,spot,z,trace)
    if not support:
        return
    hits,confirmed=support
    a,b,l,r=times
    # Preserve both displaced controls on even the slowest time base.
    # The complete recording has more context than the isolated phrase.
    inset=max(0,(b-a-580+1)//2)
    full=proof(editor,rec,pcm,text,z.value,a+inset,b-inset)
    if not full:
        return dict(incompleteCheck=1)
    if (full[2]<7. or full[3] is None or full[3]<3. or z.prev and (full[0]<4 or full[1]<.4)
            or not z.prev and full[0]<3 and not z.rhotic):
        return
    excerpt=waveform(np.frombuffer(pcm[l*32:r*32],'<i2'),1.,3072)
    if not excerpt:
        return
    lo,hi=a-l+192,b-l+192
    phrase=z.lead+z.word+'。'
    short=proof(editor,rec,excerpt,z.lead+z.prev+'。',phrase,lo,hi)
    if not short:
        return dict(incompleteCheck=1)
    if short[0]<5 or short[1]<4 or short[2]<8:
        return
    # Distinguish a strong prefix from a fully heard phrase. If the last
    # phone was reduced into the first peak, mask its release, not the silence.
    u,v=(hi-round(.34*(hi-lo)),hi) if z.prev else (lo+220,lo+395)
    ending=proof(editor,rec,excerpt,z.lead+z.word[:-1]+'。',phrase,u,v)
    if not ending:
        return dict(incompleteCheck=1)
    if (ending[0]<(4 if z.prev else 6) or ending[1]<(.6 if z.prev else 4.)
            or ending[2]<2.4 or ending[3] is None or ending[3]<1.2):
        return
    if z.prev:
        # A language model can complete a common marker despite an elided
        # middle syllable. Compare each shorter form on the original clock.
        for pos in range(1,len(z.word)-1):
            rival=z.value[:z.begin+pos]+z.value[z.begin+pos+1:]
            inside=proof(editor,rec,pcm,rival,z.value,a+inset,b-inset)
            if not inside:
                return dict(incompleteCheck=1)
            if (inside[0]<4 or inside[1]<.9 or inside[2]<3.
                    or inside[3] is None or inside[3]<1.5):
                return
    return z.value,dict(accepted=1,added=len(z.word)-len(z.prev),junctionRestored=1,
                         localComplete=confirmed,
                         junctionReplaced=int(bool(z.prev)),acousticVotes=len(tracks),localHits=hits,
                         maskedDrop=round(full[2],3),shiftedMargin=round(full[3],3),
                         isolatedLift=round(short[2],3),finalLift=round(ending[2],3))
