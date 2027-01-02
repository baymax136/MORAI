"""A reduced conjunction at the very end of a single speaker's utterance.

The word is obtained from a free decode which excludes the preceding
clause. A closing syllable alone, common collocation or silent tail is
insufficient. Check the *two* peaks in order, attachment to the previous
clause and changes in likelihood on the original and a short recording.
"""
from statistics import median
import re
import numpy as np
from audio18 import clean,NOISE,CRITICAL,LITERAL
from edges19 import clean_wave
from listen19 import moment,waveform
from tempo19 import balance,elongate
from repeatloss19 import DANGEROUS,validate
from support19 import SENSITIVE,REPEATED
from bridge19 import risk

LAST=re.compile('然后|那么|就是|还有|另外|比如|而且|这个|那个')
FORM=re.compile(r'[一-鿿，。、 ,]{6,122}[一-鿿]。?')
# All views are unprompted. Use both pitch-preserving and ordinary shifts.
PLANS=((1.,0,2144),(.956,1,2624),(.945,2,4544),(.8,4,1888))


def zone(t,text,edge,ms):
    if (edge.side!='suffix' or edge.units or not 1<=edge.unmatched<=2 or
            not FORM.fullmatch(text) or not 1900<=ms<=19700 or
            any(p.search(text) for p in (LITERAL,SENSITIVE,DANGEROUS,NOISE)) or
            getattr(t,'simultaneous',None) is None):
        return
    u,_,aligned=t.hypotheses(text)
    if not 7<=len(u)<=100 or len(aligned)<.74*len(u):
        return
    j=aligned[-1][1]
    if (len(t.events)-1-j!=edge.unmatched or t.events[j].probability<.8 or
            aligned[-3:]!=[(len(u)-3+i,j-2+i) for i in range(3)] or
            np.max(t.simultaneous[t.events[j].frame:,0])>.14):
        return
    a=moment(t.events[j])//16
    b=moment(t.events[-1])//16
    if (a<1380 or not 365<=b-a<=870 or not 130<=ms-b<=600 or
            not a+35<=edge.start//16<b-75 or t.events[-1].probability<.35):
        return
    return a,b


def views(pcm,a,lead):
    p=a-lead
    for rate,fx,pad in PLANS:
        z=np.frombuffer(pcm[p*32:],'<i2')
        if fx&1:
            z=clean_wave(z)
        if fx&2:
            z=balance(z)
        if fx&4:
            z=elongate(z,rate,240)
        wave=waveform(z,1. if fx&4 else rate,pad)
        if wave:
            yield wave,(p,rate,pad)


def proposal(x,ends):
    if len(ends)!=len(PLANS):
        return
    unique={k for k in ends if LAST.fullmatch(k)}
    if len(unique)!=1:
        return
    word=unique.pop()
    if (ends.count(word)<3 or word in x or word[0]==x[-1] or
            any(t and t!=word and not (len(t)<=2 and t.endswith(word[-1])) for t in ends) or
            risk(x,x+word,len(x),len(x),word) or REPEATED.search(x+word) or
            CRITICAL.findall(x)!=CRITICAL.findall(x+word)):
        return
    return word



def attached(editor,rec,pcm,anchor,last,x,word,trace):
    positive,aligned,joined=set(),set(),0
    complete=both=0
    first,second=[],[]
    for lead in (380,830,1340):
        readings=list(views(pcm,anchor,lead))
        if len(readings)!=len(PLANS):
            return
        tracks=editor.shifted(rec.models,[v for v,_ in readings])
        if len(tracks)!=len(readings):
            return
        for t,(wave,(origin,rate,pad)) in zip(tracks,readings):
            got=rec.decode(wave)
            trace['windows']=trace.get('windows',0)+1
            if NOISE.search(got):
                return
            suffix=clean(got)
            ok=suffix.endswith(x[-3:]+word) and suffix.count(word)==1
            if ok:
                joined+=1
                positive.add(lead)
            target=t.alphabet.split(word)
            if (len(t.events)<3 or len(target)!=2 or
                    any(e.phone not in u.alternatives or e.probability<.38
                        for e,u in zip(t.events[-2:],target))):
                continue
            p,q=(origin+round((moment(v)-pad)*rate/16) for v in t.events[-2:])
            if not (anchor+115<=p and 115<=q-p<=440 and abs(q-last)<=105):
                continue
            first.append(p)
            second.append(q)
            aligned.add(lead)
            complete+=1
            both+=int(ok)
    if (joined>=3 and len(positive)>=2 and len(aligned)>=2 and complete>=3 and both
            and max(first)-min(first)<=130 and max(second)-min(second)<=125):
        return round(median(first)),round(median(second)),dict(
            attachedViews=joined,attachedPaths=complete,attachedExact=both)


def contrast(editor,rec,clip,before,after,a,b):
    scores=editor.attribution(rec.models,clip,before,after,a,b,phases=True)
    result=validate(scores)
    if result is None:
        return
    wins,diff,_,sides=result
    return (float(median(wins)),float(median(diff)),float(median(sides)),
            int(np.sum(sides>0.)),int(np.sum(wins>0.)),int(np.sum(diff>5.)))


def stable(z):
    return (z and z[0]>-5. and z[1]>=12. and z[2]>=5. and z[3]>=5 and z[4]>=1 and z[5]>=5)



def examine(editor,rec,t,pcm,text,edge,rereads,trace):
    times=zone(t,text,edge,len(pcm)//32)
    if not times:
        return
    a,b=times
    x=clean(text)
    ends=[]
    for wave,_ in views(pcm,a,30):
        fragment=rec.decode(wave)
        trace['windows']=trace.get('windows',0)+1
        if NOISE.search(fragment):
            return
        ends.append(clean(fragment))
    word=proposal(x,ends)
    if not word or t.events[-1].phone not in t.alphabet.split(word)[-1].alternatives:
        return
    # Require the final sound (or both sounds) after the identical anchor
    # in an unprompted whole view, without borrowing a neighbouring turn.
    if (len(rereads)!=2 or not any(clean(v).endswith((x[-5:]+word,x[-5:]+word[-1])) for v in rereads)
            or not all(clean(v).endswith((x[-5:],x[-5:]+word,x[-5:]+word[-1])) for v in rereads)):
        return
    proof=attached(editor,rec,pcm,a,b,x,word,trace)
    if not proof:
        return
    first,last,details=proof
    left,right=first-100,last+90
    mark=dict(reviewMs=[max(0,a-235),len(pcm)//32],agreement=ends.count(word),
              possibleMulti=1,detected=1,detached=1,**details)
    abstain=(text,dict(mark,manual=1,listenFor=word))
    if left<a+55 or right>len(pcm)//32 or right-left>540:
        return abstain
    new=text.rstrip('。')+'，'+word+('。' if text.endswith('。') else '')
    if clean(new)!=x+word:
        return abstain
    # Test the full passage, a shorter phrase with the same terminal
    # punctuation, and the last sound relative to a truncated word.
    pad=bytes(400*32)
    short=a-830
    local=pad+pcm[short*32:]+pad
    before=x[-8:]+'。'
    after=x[-8:]+'，'+word+'。'
    part=contrast(editor,rec,local,before,after,left-short+400,right-short+400)
    if part is None:
        return text,dict(mark,manual=1,incompleteCheck=1)
    if not stable(part) or part[4]<2:
        return abstain
    begin=a-30
    close=pad+pcm[begin*32:]+pad
    release=contrast(editor,rec,close,word[0]+'。',word+'。',last-begin+305,last-begin+475)
    if release is None:
        return text,dict(mark,manual=1,incompleteCheck=1)
    if (release[0]<5. or release[1]<6. or release[2]<2. or release[3]<5 or release[4]!=6):
        return abstain
    # Keep both adjacent control masks on the original clock, including
    # the unpadded first view. At a file edge there may be too little
    # room beyond the release to test a second mask.
    flank=min(90,(10*(len(pcm)//32-last-16)-9*(last-first))//28)
    if flank<42:
        return abstain
    full=contrast(editor,rec,pcm,text,new,first-flank,last+flank)
    if full is None:
        return text,dict(mark,manual=1,incompleteCheck=1)
    if not stable(full):
        return abstain
    return new,dict(mark,accepted=1,added=len(word),tail=1,attribution=1,
                    isolatedLift=round(part[1],3),maskedDrop=round(full[1],3),
                    shiftedMargin=round(full[2],3),finalLift=round(release[1],3))

