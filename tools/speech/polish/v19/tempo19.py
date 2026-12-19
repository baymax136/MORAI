"""Review compressed Mandarin only when the primary timing and words disagree.

The same ASR is re-used without a prompt. Changed tempo can expose a fused
syllable but it can also amplify a plausible completion. Full-utterance
agreement only creates a proposal. A committed replacement additionally
needs independent phone paths and localized acoustic support.
"""
from collections import Counter
from difflib import SequenceMatcher
from statistics import median
import re
from listen19 import moment
from alignment19 import LATIN
from support19 import SENSITIVE,UNCERTAIN,REPEATED,FILL
from audio18 import clean,CRITICAL,NAME_BEFORE,NAME_AFTER,HAN,NOISE

import numpy as np
from edges19 import clean_wave
from audio18 import MAX_PCM,checked

def elongate(signal,rate,hop):
    """Pitch-preserving overlap-add. Correlate the prior tail at each splice."""
    if not .54<=rate<=1. or not 128<=hop<=448 or len(signal)<hop*3:
        raise ValueError("Invalid rate or duration")
    if rate==1:
        return signal
    n=round(len(signal)/rate)
    a=np.pad(signal.astype(np.float32),(0,hop*3))
    win=np.sin((np.arange(hop,dtype=np.float32)+.5)*(np.pi/(2*hop)))**2
    comp=1.-win
    out=np.zeros(n+hop*2,np.float32)
    out[:2*hop]=a[:2*hop]
    search=min(hop//2,132)
    penalty=.09*(np.arange(-search,search+1)/search)**2
    sq=np.r_[0.,np.cumsum(a.astype(float)**2)]
    begin=0
    for i in range(hop,n,hop):
        aim=round(i*rate)
        start=max(aim-search,begin+hop//8)
        stop=aim+search+1
        tail=out[i:i+hop]
        scores=np.correlate(a[start:stop+hop-1],tail,'valid')
        energy=sq[start+hop:stop+hop]-sq[start:stop]+hop*16
        score=scores/np.sqrt(energy*(tail@tail+hop*16))-penalty[2*search+1-len(energy):]
        begin=start+int(np.argmax(score))
        out[i:i+hop]=tail*comp+a[begin:begin+hop]*win
        out[i+hop:i+2*hop]=a[begin+hop:begin+hop*2]
    return np.clip(np.rint(out[:n]),-32768,32767).astype('<i2')

def balance(signal):
    x=signal.astype(np.float32)
    parts=np.pad(x,(0,-len(x)%160)).reshape(-1,160)
    power=np.mean(parts**2,axis=1,dtype=np.float64)
    amp=np.sqrt(np.convolve(power,np.hanning(11)/5,'same'))
    ref=np.percentile(amp,88)
    gain=np.clip((ref/np.maximum(amp,1.))**.7,.75,4.)
    # Leave stationary background alone.
    gain=1.+(gain-1.)*np.minimum(1.,amp/max(.08*ref,1.))
    result=x*np.interp(np.arange(len(x)),np.arange(len(amp))*160+80,gain)
    return np.clip(np.rint(result),-32768,32767).astype('<i2')

PLANS=((.80,256,0,1664),(.70,320,1,4000),(.84,240,2,5824),(.61,224,0,4384),(.76,384,3,7808),(1.,256,3,3416))
def elastic(wave,plans=PLANS):
    signal=np.frombuffer(checked(wave),'<i2')
    pool={0:signal}
    for rate,hop,method,shift in plans:
        if method not in pool:
            if method&1 and 1 not in pool:
                pool[1]=clean_wave(signal)
            if method&2:
                pool[method]=balance(pool[method&1])
        x=pool[method]
        z=max(rate,len(x)/(MAX_PCM//2-shift-2400))
        if z>1:
            return
        clip=elongate(x,z,hop)
        yield np.pad(clip,(shift,2080)).astype('<i2').tobytes()

RISK=re.compile(r'也许|大概|始终|应当|应该|禁止|可以|想要|有权|交给|送到|开会|批复|'
                r'[一零〇许别无非很从把可敢想能应须需会要得以]不|[他她它咱您我你哪谁其这那们]|'
                r'[一零〇几两多百千万亿每才只曾还都再又总最]|公司|大学|医院|门店|先生|小姐|队长|小区|银行|广场')
ALLOWED=re.compile(r'[一-鿿，。？！、,.?!；; ]+')

def zones(track,text,ms,full=False):
    """Look only at unmatched spans between two alignment anchors or at an edge."""
    if not (950<=ms<=(18100 if full else 6800) and 7<=len(text)<=116 and
            ALLOWED.fullmatch(text)) or SENSITIVE.search(text):
        return
    units,_,matches=track.hypotheses(text)
    n=len(units)
    if not 7<=n<=94 or len(matches)<max(4,.48*n) or any(z.number or z.phone in (-1,LATIN) for z in units):
        return
    events=track.events
    path=[(-1,-1),*matches,(n,len(events))]
    def pos(j):
        return 0 if j<0 else ms if j>=len(events) else moment(events[j])//16
    for (i,a),(j,b) in zip(path,path[1:]):
        src=j-i-1
        count=b-a-1
        if not src or not count or max(count,src)>9:
            continue
        edge=(i<0 or j==n)
        left,right=pos(a),pos(b)
        solid=sum(z.probability>.57 for z in events[a+1:b])
        if (edge and src>=3 and count>=2 and solid and (n<18 or 4.55*ms<1000*n) or
                n<20 and src>=2 and right-left>=315 and len(matches)/n>=.6 and solid<=1 or
                src>=3 and count>=3 and 1000*n>=5.1*ms and solid>=2 or
                count>=3 and count>src and solid and (src<3 or ms<9900) or
                edge and count>=2 and solid>=2 and 1<=count-src<=6):
            yield (i+1,j,left,right)


def proposal(x,y,regions):
    if not (1<=len(y)-len(x)<=5 and HAN.fullmatch(y)) or NOISE.search(y):
        return
    ops=[z for z in SequenceMatcher(None,x,y,autojunk=False).get_opcodes() if z[0]!='equal']
    if len(ops)!=1:
        return
    _,i,j,a,b=ops[0]
    v=y[a:b]
    if not (2<=len(v)<=9 and i+len(x)-j>=6) or FILL.fullmatch(v) or REPEATED.search(x):
        return
    choices=[z for z in regions if i<=z[1]+1 and j>=z[0]-1]
    if len(choices)!=1 or v in x:
        return
    if any(y[p:p+n]==y[p+n:p+2*n] for n in range(1,6)
           for p in range(max(0,i-2*n+1),min(b,len(y)-2*n+1))):
        return
    return (i,j,v,*choices[0][2:])


def paths(track,x,y,i,j,k):
    a,b=track.likelihood(x),track.likelihood(y)
    if a is None or b is None:
        return -100.,0.,0,False
    def support(text,left,right):
        hit=dict(track.hypotheses(text)[2])
        return [track.events[hit[m]].probability if m in hit else 0. for m in range(left,right)]
    new=support(y,i,k)
    previous=support(x,i,j)
    return b-a,sum(new)-sum(previous),sum(z>.63 for z in new),min(new[-2:])>.56


def verify(editor,recognizer,track,text,wave,regions,heard,others,trace):
    """Allow only one supported edit. Discard unverified wording of any alert."""
    import phase19
    x=clean(text)
    if not regions or not HAN.fullmatch(x):
        return
    others=[track,*others] if others and others[0] is not track else others
    # Abandon early when four complete, concordant readings are impossible.
    votes=Counter()
    clips=[]
    for clip in elastic(wave):
        clips.append(clip)
        target=clean(recognizer.decode(clip))
        trace['tempoViews']=trace.get('tempoViews',0)+1
        if proposal(x,target,regions):
            votes[target]+=1
        if max(votes.values(),default=0)+len(PLANS)-len(clips)<4:
            return
    if len(clips)!=len(PLANS) or not votes:
        return
    y,count=votes.most_common(1)[0]
    if count<4:
        return
    i,j,v,left,right=proposal(x,y,regions)
    repeated=sum(clean(z)==y for z in heard)
    old=x[i:j]
    change=old+v
    info=dict(tempoVotes=count,agreement=repeated,reviewMs=[max(0,left-175),right+140],
              detected=1,possibleMulti=1,multi=1)
    if (CRITICAL.findall(x)!=CRITICAL.findall(y) or UNCERTAIN.search(change) or
            SENSITIVE.search(y) or RISK.search(change)):
        # The repeated view is evidence to revisit a question, not a decision
        # about its negation, amount, subject or modality.
        if (UNCERTAIN.search(v) or CRITICAL.search(v)) and (count>=5 or repeated or not old):
            return text,dict(info,manual=1,important=1,tempoReview=1,listenFor=v if not old else '')
        return
    if count<5 or not repeated or not old or NAME_BEFORE.search(x[max(0,i-5):i]) or NAME_AFTER.match(x[j:j+5]):
        return
    k=i+len(v)
    terms=editor.index.words
    if (len(old)>1 and terms.get(old,0)>=5 or
            NAME_BEFORE.search(change) or NAME_AFTER.search(change) or
            re.search(r'连同|同意|批准|就要|需要|必须|名字|原话|专有|重点|授权|金额|付款|订单|[省市区县号街路镇站校店厂村]',change)):
        return
    # One short merged word between anchors, or a compressed end with a
    # long attested word. Neither path writes across any punctuation.
    tail=(j==len(x) and i>=6 and 3<=len(old)<len(v)<=8 and
          any(terms.get(v[-n:],0)>=6 for n in range(4,len(v)+1)))
    inner=(1<=i and j<=len(x)-5 and len(old)==1 and len(v)==2 and
           terms.get(v,0)>=8 and repeated==2 and len(x)<=84)
    if not (tail or inner):
        return
    indices=[m.start() for m in re.finditer('[一-鿿]',text)]
    a,b=indices[i],indices[j-1]+1
    if text[a:b]!=old:
        return
    out=text[:a]+v+text[b:]
    if not others:
        other_clips=list(phase19.audio_views(wave))
        if len(other_clips)!=len(phase19.PHASES):
            return
        others=[track,*editor.shifted(recognizer.models,other_clips)]
    regular=[paths(t,x,y,i,j,k) for t in others]
    if (len(regular)!=6 or regular[0][0]<1. or median(t[0] for t in regular)<2. or
            sum(t[1]>.5 for t in regular)<4):
        return
    slow=[paths(t,x,y,i,j,k) for t in editor.shifted(recognizer.models,clips)]
    if (len(slow)!=6 or median(t[0] for t in slow)<5. or sum(t[1]>.5 for t in slow)<5):
        return
    if inner:
        from agreement19 import preference
        if sum(t[3] for t in regular+slow)<2:
            return
        score=preference(editor,x,y,i,j,k)
        if not score or score[0]<.96 or score[1]<7. or score[2]<3. or score[3]<-2.:
            return
    elif (sum(t[3] for t in slow)<4 or max(t[2] for t in slow)<3 or
          max(t[2] for t in regular)<2 or len(x)*1000<4.35*(len(wave)//32)):
        return
    # A localized mask on the word's distinguishing phones must remove
    # evidence for the change, even against a shorter neutral alternative.
    if tail:
        lo=max(left,right-530)
        hi=min(right,len(wave)//32)
    else:
        lo=max(0,left-80)
        hi=min(len(wave)//32,right+80)
    if hi-lo<120:
        return
    proof=editor.attribution(recognizer.models,wave,text,out,lo,hi,phases=True,neutral=text[:a]+text[b:])
    if not proof:
        trace['incompleteCheck']=1
        return
    wins,ablated,versus,_=proof
    drop=[u-v for u,v in zip(wins,ablated)]
    if len(drop)!=6 or median(wins)<5 or median(drop)<9. or sum(z>0 for z in drop)<5:
        return
    if tail:
        if min(versus)<1 or median(versus)<6.:
            return
        distinction=editor.attribution(recognizer.models,wave,text,out,lo,hi,phases=True)
        if not distinction:
            trace['incompleteCheck']=1
            return
        if median(u-v for u,v in zip(*distinction[:2]))<4.:
            return
    elif median(versus)<-3. or max(versus)<0:
        return
    return out,dict(info,accepted=1,tempoPatch=1,added=len(y)-len(x),transcribed=len(v),
                    tail=int(tail),attribution=1,maskedDrop=round(median(drop),3))

