"""Locate a short, poorly explained stretch in a single speaker's natural draft.

A phone detector can point to a time even when there is no defensible
transcript. The model score alone must never create a word or a marker.
"""
from dataclasses import dataclass
from collections import defaultdict
from difflib import SequenceMatcher
import re
import numpy as np
from audio18 import clean,HAN,NOISE
from alignment19 import LATIN
from focus19 import filtered,span,time_at
from listen19 import moment,quiet,waveform
from phase19 import PHASES,ORIGINAL
from tempo19 import balance,elongate
from edges19 import clean_wave


@dataclass(frozen=True)
class Suspect:
    center:int
    begin:int
    stop:int
    score:float
    voices:float

    def bounds(self,ms):
        a,b=self.begin,self.stop
        return [max(0,a-240),min(ms,b+290)]


def peak(track,trace,text,ms,*,full=False,threshold=None):
    if (trace is None or not 850<=ms<=23000 or not 3<=len(text)<=155 or
            NOISE.search(text) or not HAN.fullmatch(clean(text))):
        return
    p=filtered(trace)[1]
    a=track.simultaneous
    if a is None or a.shape!=(len(p),3):
        return
    j=int(np.argmax(p))
    value=float(p[j])
    required=threshold if threshold is not None else .59 if full else .74
    if value<required:
        return
    lo,hi=span(p,j,max(.24,.59*value),12)
    if hi-lo<2:
        return
    crowd=np.convolve(.35*a[:,0]+.65*a[:,1],(.15,.2,.3,.2,.15),'same')
    voices=float(crowd[max(0,lo-2):hi+3].max())
    if voices>=.74:
        return
    center=time_at(j,ms)
    first=max(center-645,time_at(lo,ms)-70,0)
    last=min(center+690,time_at(hi,ms)+115,ms)
    return Suspect(center,first,last,round(value,5),round(voices,5))


def gaps(track,text,event,plan,ms):
    """Unaccounted events between reliable characters, timed on the source clock."""
    units,_,pairs=track.hypotheses(text)
    events=track.events
    if len(pairs)<max(2,.40*len(units)) or not events:
        return
    rate,pad,_=plan
    def clock(k):
        if k<0:
            return 0
        if k>=len(events):
            return ms
        return max(0,min(ms,round((moment(events[k])-pad)*rate/16)))
    left=event.begin-110
    right=event.stop+130
    anchors=[(-1,-1),*pairs,(len(units),len(events))]
    for (i,a),(j,b) in zip(anchors,anchors[1:]):
        if (b-a<2 or b-a>17 or j-i>13 or clock(a)>right or clock(b)<left):
            continue
        phones=[(events[k],clock(k)) for k in range(a+1,b) if left<=clock(k)<=right]
        if not phones or any(e.phone==LATIN for e,t in phones):
            continue
        power=[e.probability for e,t in phones]
        yield (i+1,j,len(phones),b-a-j+i,sum(q>=.48 for q in power),round(max(power),3),
               phones[0][1],phones[-1][1])


def assess(tracks,text,event,ms):
    if len(tracks)!=len(PHASES)+1:
        return
    items=[]
    for track,plan in zip(tracks,(ORIGINAL,*PHASES),strict=True):
        choices=list(gaps(track,text,event,plan,ms))
        if not choices:
            continue
        items.append(max(choices,key=lambda z:(min(z[3],4),z[4],z[5])))
    coverage=len(items)
    strong=sum(z[4]>=1 for z in items)
    extra=sum(z[3]>=1 for z in items)
    multi=sum(z[3]>=2 for z in items)
    return dict(coverage=coverage,strong=strong,extra=extra,multi=multi)


PROBES=(
    (1480,1630,1.,1.,0),(830,995,.942,1.,1),(2410,2810,1.,1.,1),
    (1340,1860,1.016,.82,2),(625,685,1.,1.,2),(1870,2260,.921,1.,0),
    (2550,1490,1.,.73,1),(1130,1940,1.,1.,3)
)


def excerpts(raw,event):
    src=np.frombuffer(raw,'<i2')
    for j,(l,r,rate,stretch,method) in enumerate(PROBES):
        a=quiet(src,(event.begin-l)*16,3000) if event.begin-l>200 else 0
        b=quiet(src,(event.stop+r)*16,3300) if event.stop+r+215<len(src)//16 else len(src)
        v=src[a:b]
        if len(v)<4000:
            return
        if method&2:
            v=clean_wave(v)
        if method&1:
            v=balance(v)
        if stretch<1.:
            v=elongate(v,stretch,256)
        pcm=waveform(v,rate,2600+738*j)
        if pcm:
            yield pcm


LIGHT=re.compile('[呃嗯啊呀哦]')


def proposals(text,heard,local):
    # Distinct views. Ignore a filler for alignment only, preserving every
    # original character and punctuation in the draft.
    out=defaultdict(dict)
    x=clean(text)
    for j,read in enumerate([*heard,*local]):
        plain=clean(read)
        if len(plain)>185 or not HAN.fullmatch(plain):
            continue
        for loose in (True,False):
            left=[i for i,c in enumerate(x) if not (loose and LIGHT.search(c))]
            old=''.join(x[i] for i in left)
            right=[i for i,c in enumerate(plain) if not (loose and LIGHT.search(c))]
            new=''.join(plain[i] for i in right)
            if not old or not new:
                continue
            ops=SequenceMatcher(None,old,new,autojunk=False).get_opcodes()
            for k,(what,a,b,c,d) in enumerate(ops):
                if what!='insert' or not 2<=d-c<=7:
                    continue
                n=0 if k==0 or ops[k-1][0]!='equal' else a-ops[k-1][1]
                m=0 if k+1==len(ops) or ops[k+1][0]!='equal' else ops[k+1][2]-b
                if (n+m<4 or n<2 and a!=0 or m<2 and b!=len(old) or
                        right[d-1]-right[c]+1!=d-c):
                    continue
                word=new[c:d]
                at=left[a-1]+1 if a else 0
                if word in x:
                    continue
                before=plain[:right[c]]
                after=plain[right[d-1]+1:]
                exact=(before.endswith(x[max(0,at-2):at]) and after.startswith(x[at:at+2]))
                out[at,word][j]=int(exact)
    for (at,word),views in out.items():
        global_n=sum(j<len(heard) for j in views)
        near_n=len(views)-global_n
        yield at,word,global_n,near_n,sum(views.values())


def bounds(track,text,event,at,word,ms):
    u,_,path=track.hypotheses(text)
    if ''.join(z.value for z in u)!=clean(text) or at>len(u):
        return
    # Both anchors have to be near the proposed insertion. A weak
    # mismatched flank must not move a candidate to an unrelated voice.
    left=max([(-1,0)]+[(k,moment(track.events[b])//16+25) for k,b in path if k<at])
    right=min([(len(u),ms)]+[(k,moment(track.events[b])//16-25) for k,b in path if k>=at])
    start,end=left[1],right[1]
    # Pauses next to a filled hesitation can be longer than the word.
    adjacent=at<len(u) and LIGHT.fullmatch(u[at].value)
    pause=680 if adjacent else 310
    if (at-left[0]>2 or right[0]-at>1 or not start-115<=event.center<=end+115
            or not 54*len(word)<=end-start<=415*len(word)+pause):
        return
    stable=left[0]==at-1 and right[0]==at
    return start,end,stable


def contradiction(text,at,reads):
    # Count support for the *old* join from local recordings of the
    # contested time. An exact old reading is stronger than a bare suffix.
    x=clean(text)
    if not at:
        return sum(clean(s).startswith(x[:4]) for s in reads)
    if at==len(x):
        return sum(clean(s).endswith(x[-4:]) for s in reads)
    phrase=x[max(0,at-2):at+2]
    if len(phrase)<4 or x.count(phrase)>1:
        return len(reads)
    return sum(phrase in clean(s) for s in reads)


def coherent(text,heard,reads):
    # Unexplained phones with an unchanged whole/decomposed transcript are
    # common for breaths or a repeated syllable before a pause.
    x=clean(text)
    if any(clean(s)!=x for s in heard):
        return False
    return sum(len(clean(s))>=3 and clean(s) in x for s in reads)>=len(reads)-2


def core_checks(raw,event):
    """Vary the two boundaries independently of the detected span."""
    src=np.frombuffer(raw,'<i2')
    windows=((660,640,1.,1.,0),(1200,870,.954,1.,1),(1440,1820,1.,1.,0),
             (1870,3740,1.,.83,1),(2440,1780,1.,1.,1),(2110,3650,.917,.91,0))
    for j,(left,right,rate,stretch,method) in zip((2,6,7,14,16,17),windows,strict=True):
        a=src[max(0,(event.center-left)*16):(event.center+right)*16]
        if len(a)<3200:
            return
        if method:
            a=balance(a)
        if stretch<1.:
            a=elongate(a,stretch,256)
        y=waveform(a,rate,2208+701*(j%8))
        if y:
            yield y


def acoustic(ordinary,trial):
    """A strong effect must disappear under a central mask and survive
    equal-duration masks shifted left and right. Evaluate on six clocks.
    """
    if ordinary is None or trial is None:
        return
    if len(ordinary)!=5 or len(trial)!=4:
        return
    wins,masked,_,sides=trial
    if (any(len(a)!=6 for a in trial) or not np.isfinite(trial).all()
            or not np.isfinite(ordinary).all()):
        return
    # All comparisons use the unmodified draft as the alternative.
    if (ordinary[0]<1. or min(ordinary[1:3])<-7. or sorted(ordinary[:3])[1]<.55
            or max(ordinary[3:])>-9. or min(wins)<-2. or sum(v>0. for v in wins)<3
            or max(masked)>-10. or min(a-b for a,b in zip(wins,masked))<11.
            or min(sides)<9. or float(np.median(sides))<14.):
        return
    return dict(counterfactual=1,maskedDrop=round(float(np.median(np.subtract(wins,masked))),3),
                shiftedMargin=round(float(np.median(sides)),3))


def allow(text,units,at,word):
    from support19 import protected,UNCERTAIN,false_start,FILL
    from quorum19 import SCOPE,ENTITY,PROTECTED
    from attribution19 import CHANGE
    x=clean(text)
    # A conditional uses 如 as a conjunction. It is not a conditional
    # when it ends a standard marker introducing an example.
    restrict=word if not re.fullmatch('比如|例如|譬如|诸如',word) else ''
    if (not 3<=at<=len(x)-3 or len(word)>5 or SCOPE.search(text)
            or protected(text,units,at,word) or false_start(x[:at],word,x[at:])
            or CHANGE.search(word) or FILL.fullmatch(word) or UNCERTAIN.search(word)
            or PROTECTED.search(restrict) or ENTITY.search(x[max(0,at-4):at]+word+x[at:at+4])
            or re.search('说错|重新|不对|错了|不是|更正|改成|换成|改口|收回|应该说',x)
            or LIGHT.search(word) or len(set(word))==1
            or re.search('[咱你他她它我谁哪姓某男女]|因为|所以|但是|同意|不同|条件|除了|还是|只要|所有',word)):
        return False
    return bool(re.fullmatch('[，, ]*',text[units[at-1].end:units[at].start]))


def test_phrase(editor,rec,raw,text,event,at,word,tracks,times,reads,near,trace):
    start,end,stable=times
    units=tracks[0].alphabet.split(text)
    if (not stable or not allow(text,units,at,word) or event.voices>.19 or
            len(text)>136 or end-start<240):
        return
    # A phrase from a single distant voice, or two voices, must never be
    # spliced into an unrelated speaker's sentence.
    if (not all(getattr(t,'simultaneous',None) is not None for t in tracks) or
            max(np.max(t.simultaneous[:,:2]) for t in tracks)>.72):
        return
    views=list(core_checks(raw,event))
    if len(views)!=6 or len(set(views))!=6:
        return
    local=[rec.decode(b) for b in views]
    trace['windows']=trace.get('windows',0)+len(views)
    hits=sum(clean(s).count(word)==1 and not NOISE.search(s) for s in local)
    # Use the *combined* vote of all fourteen local decodes.
    # Two full and at least three local readings must outweigh any
    # localized alternative by more than two to one.
    conflicts=contradiction(text,at,[*reads,*local])
    if hits<2 or conflicts>2 or 2+near+hits<=2*conflicts:
        return
    pivot=units[at].start
    sep='，' if LIGHT.match(text[pivot:]) and text[pivot-1]=='，' else ''
    # Keep the two scored strings identical except for the word itself.
    # The optional comma before a hesitation is a display decision.
    proposed=text[:pivot]+word+text[pivot:]
    # Controlled test of the predicted peak, never a search for a mask
    # that happens to make a proposed phrase more probable.
    a=max(start,event.center-230)
    b=min(end,event.center+220)
    if b-a<230:
        return
    ordinary=editor.attribution(rec.models,raw,text,proposed,a,b)
    if ordinary is None:
        trace['incompleteCheck']=1
        return
    if ordinary[0]<1.:
        return
    proof=editor.attribution(rec.models,raw,text,proposed,a,b,phases=True)
    extra=acoustic(ordinary,proof)
    if extra:
        rendered=text[:pivot]+word+sep+text[pivot:]
        return rendered,dict(extra,accepted=1,added=len(word),gapRestored=1,
                             gapExtraHits=hits,gapConflicts=conflicts,gapLocal=near,agreement=2)


def verify(editor,rec,raw,text,event,heard,tracks,trace,*,full=False,terms=()):
    if not event or len(tracks)!=6:
        return
    ms=len(raw)//32
    tally=assess(tracks,text,event,ms)
    multi=tally['multi']
    count=tally['coverage']
    strong=tally['strong']
    extra=tally['extra']
    persistent=(count>=5 and strong>=4 and extra>=4 and multi>=3)
    if not (persistent or count>=3 and extra>=2 or full and count>=2 and strong):
        return
    if event.score<.74 and not full and not persistent:
        return
    clips=list(excerpts(raw,event))
    if len(clips)!=len(PROBES):
        return
    reads=[rec.decode(b) for b in clips]
    trace['windows']=trace.get('windows',0)+len(reads)
    if coherent(text,heard,reads):
        return
    pool=[]
    for at,word,total,near,strict in proposals(text,heard,reads):
        if total+near<3 and not (total+near==2 and persistent):
            continue
        times=bounds(tracks[0],text,event,at,word,ms)
        if times:
            pool.append((at,word,total,near,strict,times))
    manual=(persistent and event.score>=(.67 if full else .81)
            or full and count>=5 and extra>=4 and strong>=3 and event.score>=.79)
    if not manual and not pool:
        return
    info=dict(detected=1,possibleMulti=1,gapScoreShown=1,gapScore=event.score,
              reviewMs=event.bounds(ms),gapAgreement=extra,gapMulti=multi)
    if len(pool)==1 and not terms:
        at,word,total,near,strict,times=pool[0]
        if (total==2 and near>=1 and strict>=1 and event.score>=.81
                and count>=4 and strong and extra>=2):
            result=test_phrase(editor,rec,raw,text,event,at,word,tracks,times,reads,near,trace)
            if result:
                out,stats=result
                return out,dict(info,**stats)
    return text,dict(info,manual=1,gapReview=1)
