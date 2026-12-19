"""Find speech between two matched anchors when even the full CTC path is incomplete."""
from dataclasses import dataclass
from collections import defaultdict
import re
import numpy as np
from audio18 import checked,clean,HAN,NOISE,LITERAL
from alignment19 import LATIN
from listen19 import moment,waveform
from support19 import protected,false_start,FILL,SENSITIVE
from edges19 import clean_wave


@dataclass(frozen=True)
class Interval:
    index:int
    start:int
    stop:int
    delta:int
    prominence:float
    certainty:float
    strength:float
    uncertain:int=0


def outline(x):
    frames=np.lib.stride_tricks.sliding_window_view(x,480)[::160].astype(np.float32)
    spectral=np.abs(np.fft.rfft(frames*np.hanning(480)))[:,3:108]
    power=spectral**2
    loud=(power.sum(1)+1.e-6)**.5/210.
    # A spectral change inside the suspected interval helps tell a second syllable
    # from a long vowel. DC, microphone movement and steady fan noise are ignored.
    z=spectral.reshape(-1,35,3).sum(-1)**.65
    norm=z/np.maximum(np.linalg.norm(z,axis=-1,keepdims=True),1.e-5)
    periodic=power.max(1)/np.maximum(power.sum(1),1.)
    return loud,norm,periodic


def locate(track,text,pcm,*,full=False):
    if not 6<=len(text)<=215 or LITERAL.search(text) or NOISE.search(text) or SENSITIVE.search(text):
        return []
    units,_,paired=track.hypotheses(text)
    if len(paired)<6 or len(paired)<.46*len(units):
        return []
    events=track.events
    times=[moment(ev)/16000. for ev in events]
    pending=[]
    for j,((a,p),(b,q)) in enumerate(zip(paired,paired[1:])):
        uncertain=b-a-1
        delta=q-p-1-uncertain
        if uncertain>2 or not -1<=delta<=9 or min(a+1,len(units)-a-1)<2:
            continue
        if uncertain and (delta<=0 and not full or times[q]-times[p]<.56+uncertain*.08):
            continue
        if q==p+1 and times[q]-times[p]<(.43 if full else .59):
            continue
        if (not all(u.phone not in (-1,LATIN) and not u.number for u in units[max(0,a-2):b+3])
                or any(ev.phone==LATIN for ev in events[p:q+1])):
            continue
        if delta and times[q]-times[p]<.34:
            continue
        if times[q]-times[p]>4.2:
            continue
        if re.search(r'[？！!?:：\n]',text[units[a].end:units[b].start]):
            continue
        adjacent=int(j>=1 and paired[j-1]==(a-1,p-1))+int(j+2<len(paired) and paired[j+2]==(b+1,q+1))
        if not adjacent:
            continue
        pending.append((a+1,p,q,adjacent,uncertain))
    if not pending:
        return []
    wave=np.frombuffer(checked(pcm),'<i2')
    loud,profiles,peaks=outline(wave)
    floor,typical=np.percentile(loud,[12,88])
    if typical<22:
        return []
    out=[]
    for index,p,q,adj,uncertain in pending:
        # The label peak lies inside the preceding syllable. Omit the onsets of both anchors.
        start,stop=times[p]+.064,times[q]-.085
        a,b=round(start*100),round(stop*100)
        if b-a<19:
            continue
        active=(loud[a:b]>max(11.,floor*1.37,typical*.065))&(peaks[a:b]>.093)
        delta=max(0,q-p-1-uncertain)
        z=profiles[a:b]
        change=1.-(z[:-7]*z[7:]).sum(1)
        novelty=float(np.sum(change*(active[:-7]|active[7:])))
        voiced=float(active.sum()*.01)
        if not delta and voiced<(.12 if full else .19):
            continue
        if not delta and novelty<(.5 if full else 1.9):
            continue
        quality=sum(e.probability for e in events[p+1:q])/max(q-p-1,1)
        if delta and (voiced<.075 or quality<.20):
            continue
        reliability=min(events[p].probability,events[q].probability)
        if reliability<.31 and delta<2:
            continue
        score=(min(delta,4)*.57+.32*quality+min(novelty,6)*.28+
               min(voiced,.7)*1.22+adj*.11+reliability*.11)
        if not full and ((not delta and score<1.91) or (delta and score<1.47)):
            continue
        out.append(Interval(index,round(start*16000),round(stop*16000),delta,
                            round(novelty,3),round(quality,3),round(score,3),uncertain))
    return sorted(out,key=lambda r:-r.strength)[:(3 if full else 1)]


def views(raw,c):
    wave=np.frombuffer(checked(raw),'<i2')
    seen=set()
    for i,(left,right,speed,dsp,pad) in enumerate([
            (740,810,1.,False,2304),(990,1150,.947,True,1648),
            (1650,1710,.987,False,2928),(486,692,.918,True,2128)]):
        a=max(0,c.start-16*left)
        b=min(len(wave),c.stop+16*right)
        if (a,b,speed) in seen:
            continue
        seen.add((a,b,speed))
        clip=wave[a:b]
        q=waveform(clean_wave(clip) if dsp else clip,speed,pad)
        if q is not None:
            yield i,q


def proposals(text,units,c,observations):
    """Never realign the entire utterance. Require both flanks within the same view."""
    at=c.index
    x=clean(text[:units[at-1].end])
    y=clean(text[units[at].start:])
    if not x or not y:
        return []
    groups=defaultdict(dict)
    for key,out in observations:
        if not out or len(out)>100 or LITERAL.search(out) or NOISE.search(out):
            continue
        s=clean(out)
        for a,w in enumerate(s):
            if w!=x[-1]:
                continue
            for b in range(a+3,min(a+12,len(s))):
                if s[b]!=y[0]:
                    continue
                word=s[a+1:b]
                if not HAN.fullmatch(word) or word in x[-len(word)-2:]+y[:len(word)+2]:
                    continue
                l=r=1
                while l<min(len(x),a+1,9) and s[a-l]==x[-l-1]:
                    l+=1
                while r<min(len(y),len(s)-b,9) and s[b+r]==y[r]:
                    r+=1
                if l+r<4 or abs(len(word)-c.delta)>max(3.,(c.stop-c.start)/16000*5):
                    continue
                groups[word][key]=max(groups[word].get(key,(0,0)),(min(l,r),l+r))
    return sorted([(len(values),max(values.values()),word) for word,values in groups.items()
                   if len(values)>=2],reverse=True)


def evidence(track,text,c,views0,listener):
    units=track.alphabet.split(text)
    from dataclasses import replace
    opts=[]
    for at in range(c.index,c.index+c.uncertain+1):
        segment=replace(c,index=at)
        opts.extend((votes,context,word,at) for votes,context,word in
                    proposals(text,units,segment,[(j,s) for j,w,s in views0]))
    opts.sort(reverse=True)
    if not opts or len(opts)>1 and opts[0][0]==opts[1][0]:
        return
    votes,(both,neighbors),word,at=opts[0]
    a,b=units[at-1].end,units[at].start
    left=clean(text[:a])
    right=clean(text[b:])
    if (false_start(left,word,right) or FILL.fullmatch(word) or
            re.fullmatch(r'(.{1,3})\1+',word) or len(set(word))==1):
        return
    verified=[]
    for j,wave,s in views0:
        raw=clean(s)
        if raw.count(word)!=1 or left[-1]+word+right[0] not in raw:
            continue
        local=listener(wave)
        section,_,paired=local.hypotheses(s)
        loc=raw.index(word)
        indexes=[i for i,z in enumerate(section) if loc<=len(clean(s[:z.start]))<loc+len(word)]
        if len(indexes)!=len(word):
            continue
        aligned=[dict(paired).get(i,-1) for i in indexes]
        if any(i<0 for i in aligned) or aligned[-1]-aligned[0]+1!=len(word):
            continue
        conf=[local.events[idx].probability for idx in aligned]
        if min(conf)>.31 and np.mean(conf)>.70:
            verified.append(min(conf))
    info=dict(extraIsland=1,agreement=votes,localChecks=len(verified),multi=1,added=len(word),
              reviewMs=[max(0,c.start//16-170),c.stop//16+190])
    if (len(verified)<2 and (votes<3 or both<2 or neighbors<6)):
        return
    if (protected(text,units,at,word) or c.uncertain or (c.stop-c.start)/16000>len(word)*.34
            or len(track.hypotheses(text)[2])<.77*len(units) or both<2 or neighbors<6 or votes<3 or
            len(verified)<3 or min(verified)<.56 or c.delta<1 or len(opts)>1 or
            word in clean(text) or not re.fullmatch('[，, ]*',text[a:b])):
        return text,dict(info,manual=1)
    out=text[:a]+word+text[a:]
    before,after=track.likelihood(text),track.likelihood(out)
    if before is None or after is None or after-before<max(3.,1.65*len(word)):
        return text,dict(info,manual=1)
    return out,dict(info,accepted=1,ctcGain=round(after-before,3))
