"""Check reductions within an intact turn after the standard editor has abstained.

A detector peak is only a location. A repair additionally needs two independent
audio renders with exactly the same placement, isolated local evidence, the
two syllables, a positive margin over shorter alternatives, and ablations.
No cross-thread cache, language prompt, reference text or gap hints.
"""
from dataclasses import dataclass
import re
import numpy as np

from audio18 import clean,CRITICAL,NOISE
from choices19 import OPEN,RISK,TITLE
from support19 import SENSITIVE
from agreement19 import LIMIT
from quorum19 import SCOPE
from phase19 import ORIGINAL,PHASES,audio_views
from listen19 import moment,waveform
from linking19 import pieces,REDIRECT
from tempo19 import balance
from voicelist19 import WORDS

STAKES=re.compile(r'责任|负责|归属|授权|同意|征求|指控|作证|承诺|条件|反对|必须|通知|确认|保证|代表|安排|批准|签字|表态|决定|表决|意见|观点|申诉|举报|投诉|'
                  r'投毒|毒性|毒品|中毒|有毒|无毒|毒害|毒素|剂量|浓度|处方|服用|药物|过敏|生命|用法|疗程|声明|承诺|委托|义务|命令|要求|让谁|严禁|拒绝|投票|赔偿|风险|质疑|不准|否认|证实|谣言|证明|承认|声明|'
                  r'说的是|提到|转述|因为|只有|否则|除非|同事|受托|发言|家长说|说过|你说|他说|她说|据说|原来是')
AGENT=re.compile('我们|咱们')
UNSAFE_NEAR=re.compile('[不未无没莫非谁他她它您咱别我你]|名字|应当|使用|去做|可以|不能|给谁|给他')
NEUTRAL=re.compile('比如|这个|那个|然后|一下|还有|时候|就是|什么|这些|这样|大家|例如')
MAYBE=re.compile('我们|你们|咱们|他们|可能|没有|应该|需要|一定|如果|已经|其实|现在|所以|因为|这个|那个|比如')


@dataclass(frozen=True)
class Peak:
    word:str
    index:int
    before:int
    after:int
    left:int
    right:int
    score:float


def locate(track,text,values):
    """Two adjacent matched characters straddle a new acoustic word.

    Reject split, duplicate, competing and near-homophone joins. Never
    replace a token, bridge a different line or infer turn boundaries.
    """
    x=clean(text)
    if (values is None or values.shape!=(len(track.logp),len(WORDS)) or
            not np.isfinite(values).all() or not 7<=len(x)<=94 or not OPEN.fullmatch(text)
            or any(v.search(text) for v in (NOISE,RISK,SENSITIVE))):
        return
    units,_,pairs=track.hypotheses(text)
    if len(units)!=len(x) or len(pairs)<.68*len(x):
        return
    features=getattr(track,'simultaneous',None)
    if features is None:
        return
    options=[]
    for (a,b),(j,d) in zip(pairs,pairs[1:]):
        if j!=a+1 or not 2<=j<=len(x)-2 or d-b>4:
            continue
        e,g=track.events[b],track.events[d]
        if not 3<=g.frame-e.frame<=11 or min(e.probability,g.probability)<.50:
            continue
        l,r=moment(e)//16,moment(g)//16
        if (not 220<=r-l<=800 or np.max(features[e.frame:g.frame+1,:2])>.17 or
                text[units[a].end:units[j].start] not in ('','，',',')):
            continue
        sums=values[e.frame+1:g.frame].max(axis=0)
        k=int(sums.argmax())
        word=WORDS[k]
        if (LIMIT.search(x[max(0,j-12):j+12]) or sums[k]<1.0 or (sums>=sums[k]-.65).sum()!=1 or
                word in x[max(j-5,0):j+5] or x.count(x[j-2:j+2])!=1):
            continue
        ph=track.alphabet.phones(word)
        if e.phone in ph or g.phone in ph or len(ph)!=2:
            continue
        if not (MAYBE.fullmatch(word) or NEUTRAL.fullmatch(word) or sums[k]>=2.5):
            continue
        options.append(Peak(word,j,units[a].end,units[j].start,l,r,float(sums[k])))
    if len(options)==1:
        return options[0]


def transcript(text,p,others):
    """Get the insertion offset from the two free second passes, including punctuation."""
    x=clean(text)
    j,w=p.index,p.word
    if len(others)!=2 or x[:j].endswith(w) or x[j:].startswith(w):
        return
    left=x[max(0,j-3):j]
    right=x[j:j+3]
    proposals=[]
    for offset in sorted({p.before,p.after}):
        y=text[:offset]+w+text[offset:]
        shape=text[max(0,p.before-3):offset]+w+text[offset:p.after+3]
        if (len(shape)<6 or clean(y)!=x[:j]+w+x[j:] or
                any(s.count(shape)!=1 or clean(s).count(left+w+right)!=1 for s in others)):
            continue
        proposals.append(y)
    if len(proposals)==1:
        return proposals[0]


def shifted_scores(views,x,p):
    """Require acoustic peaks at the same time, without a label from the ASR decoder."""
    w=p.word
    k=WORDS.index(w)
    y=x[:p.index]+w+x[p.index:]
    if len(views)!=1+len(PHASES):
        return
    out=[]
    for track,(rate,pad,_) in zip(views,(ORIGINAL,*PHASES),strict=True):
        if getattr(track,'voicing',None) is None:
            return
        time=np.arange(len(track.logp))
        ticks=(1000*(time//13)+80*(time%13)-pad/16)*rate
        zone=np.flatnonzero((ticks>=p.left)&(ticks<=p.right))
        if not len(zone) or np.max(track.simultaneous[zone,:2])>.23:
            return
        peak=track.voicing[zone,k]
        best=int(peak.argmax())
        pair=track.alphabet.phones(w)
        mass=np.exp(track.logp[zone][:,pair])
        head,tail=mass.max(0)
        ordered=bool(mass[:,0].argmax()<mass[:,1].argmax())
        prev,extra=track.likelihood(x),track.likelihood(y)
        if prev is None or extra is None:
            return
        out.append((float(peak[best]),float(ticks[zone[best]]),head,tail,ordered,extra-prev))
    a=np.asarray(out,dtype=float)
    if not np.isfinite(a).all() or np.ptp(a[:,1])>240 or min(a[:,0])<.30:
        return
    return a


def isolated(pcm,p):
    signal=np.frombuffer(pcm,dtype='<i2')
    for a,b,ratio,pad in ((4,7,1.,1910),(55,-15,.91,3180),(24,45,.97,4700),
                          (75,-10,1.,6500),(-22,22,.87,2350),(55,36,1.05,3500)):
        clip=balance(signal[max(0,(p.left+a)*16):min((p.right+b)*16,len(signal))])
        y=waveform(clip,ratio,pad)
        if y:
            yield y


def audible(scores):
    peaks,_,stems,tails,ordered,gains=scores.T
    return bool(min(peaks)>1.9 and np.median(peaks)>2.8 and min(stems)>.58 and min(tails)>.08
                and np.median(tails)>.19 and ordered.sum()>=5 and min(gains)>.1 and np.median(gains)>1.6)


def permitted(text,value,p):
    if (not value or not (AGENT.fullmatch(p.word) or NEUTRAL.fullmatch(p.word))
            or any(v.search(s)for v in (SENSITIVE,STAKES,SCOPE,REDIRECT,RISK,TITLE)for s in (text,value))
            or not AGENT.fullmatch(p.word) and CRITICAL.findall(text)!=CRITICAL.findall(value)):
        return False
    x=clean(text)
    j=p.index
    if (not 3<=j<=len(x)-3 or UNSAFE_NEAR.search(x[j-2:j+2]) or
            x.count(x[j-2:j+2])!=1 or p.word in x[max(j-6,0):j+6]
            or re.search(r'(.{1,4})\1',clean(value)[max(0,j-3):j+5])):
        return False
    if not AGENT.fullmatch(p.word):
        return True
    # A repeated first-person plural already in this same uninterrupted
    # turn may be restored. Never introduce a new person or drop any other
    # protected token. An alternate singular competes in margin().
    return (x.count(p.word)==1 and clean(value).count(p.word)==2 and
            x.count(p.word[0])>=2 and not re.search('[你您咱他她它谁]|对话|转告|代替|引用|别人',x.replace(p.word,'')) and
            not any(v!=p.word[0] for v in CRITICAL.findall(x))
            and clean(value)==x[:j]+p.word+x[j:])


def acoustic(votes):
    if not votes or any(len(a)!=6 for a in votes):
        return False
    evidence=np.asarray(votes,dtype=float)
    wins,masked,absolute,off=evidence
    return bool(np.isfinite(evidence).all() and min(wins)>1.5 and np.median(wins)>4.
                and min(absolute)>1.5 and min(off)>6. and min(wins-masked)>13.
                and max(masked)<-3.0)


def evaluate(editor,rec,track,pcm,text,p,other,peers,trace):
    """Correlated rereads can veto a change. Only a pre-existing spelling may be used."""
    x=clean(text)
    j=p.index
    w=p.word
    if not peers:
        clips=list(audio_views(pcm))
        if len(clips)!=len(PHASES):
            return
        peers=[track,*editor.shifted(rec.models,clips)]
    scores=shifted_scores(peers,x,p)
    if scores is None:
        return
    peaks,_,stems,tails,order,gains=scores.T
    strong=audible(scores)
    if not strong and not (MAYBE.fullmatch(w) and np.median(peaks)>=1.1 and min(peaks)>.60):
        return
    crops=list(pieces(pcm,p.left,p.right))
    tiny=list(isolated(pcm,p))
    if len(crops)!=12 or len(tiny)!=6 or len(set(tiny))<5:
        return
    local=[clean(rec.decode(signal))for _,signal in crops]
    short=[clean(rec.decode(signal))for signal in tiny]
    trace['windows']=trace.get('windows',0)+len(local)+len(short)
    left,right=x[j-2:j],x[j:j+2]
    a=sum(s.count(left+w)==1 for s in local[:4])
    b=sum(s.count(w+right)==1 for s in local[4:8])
    both=sum(s.count(left+w+right)==1 for s in local[8:])
    solo=sum(s.count(w)==1 and len(s)<=6 for s in short)
    supported=sum(s.count(w)==1 for s in local)
    placed=transcript(text,p,other)
    consistent=any((strong and (solo>=3 or a+b+both>=2),
                    min(peaks)>1.6 and min(stems)>.27 and min(tails)>.09 and min(gains)>-2.
                    and b>=2 and supported>=5 and solo>=3,
                    a>=3 and b>=2 and both>=1 and solo>=5 and supported>=8))
    if not consistent:
        return
    # A muted region with the same score may be a contextual guess.
    from relisten19 import mute
    hidden=editor.acoustic(rec.models,mute(pcm,p.left+30,p.right-30))
    frames=np.arange(len(hidden.voicing))
    ticks=frames//13*1000+frames%13*80
    selected=hidden.voicing[(ticks>=p.left-80)&(ticks<=p.right+80),WORDS.index(w)]
    if not len(selected) or max(selected)>-1. or peaks[0]-max(selected)<4.:
        return
    info=dict(weakWord=1,detected=1,possibleMulti=1,multi=1,review=1,manual=1,
              important=1,listenFor=w,position=j,isolatedVotes=solo,joinedVotes=a+b+both,
              acousticVotes=int((gains>0).sum()),reviewMs=[max(0,p.left-265),p.right+310])
    if not (strong and a+b+both>=2 and permitted(text,placed,p)):
        return text,info
    pad=min(70,max(15,(p.right-p.left)//9))
    y=x[:j]+w+x[j:]
    proof=editor.attribution(rec.models,pcm,x,y,p.left+pad,p.right-pad,phases=True)
    if proof is None:
        return text,dict(info,incompleteCheck=1)
    if not acoustic(proof):
        return text,info
    # Include shorter versions, other persons, fillers and homophones.
    # A missing plural syllable alone must not change the spoken subject.
    rivals=list(dict.fromkeys((w,'',w[0],w[1],'呃','嗯','我们','你们','他们','咱们','那个','这个')))
    margin=editor.margin(rec.models,pcm,[x[:j]+z+x[j:]for z in rivals])
    if margin is None or margin<2.75:
        return text,info
    return placed,dict(weakWord=1,detected=1,possibleMulti=1,multi=1,review=1,agreement=2,
                       accepted=1,added=2,position=j,isolatedVotes=solo,joinedVotes=a+b+both,
                       acousticVotes=6,reviewMs=[p.left,p.right],spokenMargin=round(margin,3))


def recheck(editor,rec,pcm,text,state,result):
    """Refine only a keep or an identical review cue. All other vetoes stand."""
    value,audit=result
    if (value!=text or audit.get('accepted') or not state.get('track')
            or any(audit.get(k) for k in ('presence','overlap','staleAudio','mismatch','silent',
                    'incompleteCheck','spellingReview','hiddenSpeech','sameDraft','keepTerm'))
            or (audit.get('important') or audit.get('manual')) and not audit.get('listenFor')):
        return result
    track=state['track']
    if getattr(track,'voicing',None) is None:
        # Paired replays made before the word head cached the two old outputs.
        # The position detector must also read the real waveform on this path.
        other=editor.acoustic(rec.models,pcm)
        if (not np.array_equal(track.logp,other.logp) or
                not np.array_equal(track.simultaneous,other.simultaneous)):
            raise ValueError('Cached acoustic path differs from live recognition')
        track=other
    p=locate(track,text,track.voicing)
    if not p:
        return result
    if audit.get('manual') or audit.get('important'):
        lo,hi=audit.get('reviewMs',(0,0))
        if audit.get('listenFor')!=p.word or not lo<=.5*(p.left+p.right)<=hi:
            return result
    packet=state.get('packet')
    if packet is None:
        from audio18 import review
        packet=review(rec,pcm,initial=text)
    if packet['heard'][0]!=text:
        return result
    peers=state.get('views')
    if peers:
        peers=[track,*peers[1:]]
    stats=dict(audit)
    import compression19
    other=packet['heard'][1:]
    check=None
    if not (audit.get('important') or audit.get('manual')):
        check=compression19.check(editor,rec,pcm,text,track,p,other,stats)
    if not check:
        check=evaluate(editor,rec,track,pcm,text,p,other,peers,stats)
    if not check:
        return value,stats
    value,details=check
    if details.get('accepted'):
        return value,dict(details,windows=stats.get('windows',0))
    return value,{**stats,**details}

