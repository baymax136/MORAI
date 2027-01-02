"""Local support for an extra phrase between two retained anchors.

A hypothesis is a bounded difference between *actual* whole-wave renders.
Neither the lexicon nor the localization model supplies absent characters.
The final text uses the punctuation and every other token of the first pass.
"""
from dataclasses import dataclass
from difflib import SequenceMatcher
from collections import defaultdict
import re
import numpy as np
import repeatloss19
from audio18 import clean,CRITICAL,HAN,LITERAL,NAME_AFTER,NAME_BEFORE,NOISE
from choices19 import TITLE,RISK,POLAR,OPEN,PERSON
from support19 import SENSITIVE,UNCERTAIN,REPEATED
from listen19 import waveform
from tempo19 import balance,elongate
from edges19 import clean_wave
from residual19 import Suspect,excerpts
from phase19 import audio_views,ORIGINAL,PHASES
from switchback19 import literal

FUNCTION=re.compile(r'[的得地了过着吧呢嘛吗呀啊呗]')
BRIDGE=re.compile(r'然后(?:呢)?|比如(?:说)?|举个例子|就是说|也就是说|就是(?:那个|这个)|之类(?:的)?|什么的|的话|这样子|那个|这个|还有|包括|那么|接着|所以(?:说)?|而且|也是|其实')
PERSONAL=re.compile(r'[你他她它您我咱祂]|谁|姓|先生|老师|导演|经理|主任|大夫|教授|师傅|女士|同志|医院|医生|律师|同事|大学|路口|地址|公司|部门|机场|地铁|银行|签名|名字')
REDIRECT=re.compile(r'说的是|才对|说反|不对|不是说|指的是|别弄|搞错|反了|应该是|再说一遍|重说|再来一遍|强调|都叫|他叫|是叫|原文|故意|假设|假如|好像|传闻|某某|名为|据说|改用|不确定|确认一下')
MODAL=re.compile('可以|应该|最好|必须|允许|禁止|同意|不同意|似乎|恐怕|只有|没准|差点|愿意|也许|建议|准许|或许|可能|如果|假设|一旦|即使|除非|未必|否则|相反|反对|支持|提议|改成|改到|或者|换成|确认|承诺')
UNSAFE=re.compile(r'[零〇一二三四五六七八九十两百千万亿几半]|(?:请|得|能|未|给|谁|某|再|去|先|要|慢|早|送|让|肯|可能|能否|先后|只有|都要|改|必须|或者|反对|赞成|取消|继续|才|忘|立即|如果|为了|因为|条件|只好|收|尽量|时间|事先|答应|大概|觉得|认为|改口|确认|打算|同样|反而|其实要|现在才|现在就)')


@dataclass(frozen=True)
class Piece:
    a:int
    b:int
    word:str
    old:str
    left:str
    right:str
    votes:int
    out:str
    before:str
    after:str
    replacement:bool


def compare(x,y):
    """Extend through a short unchanged middle syllable. Share no outside edits."""
    if x==y or not 5<=len(y)<=126 or not HAN.fullmatch(y):
        return
    diff=SequenceMatcher(None,x,y,autojunk=False)
    if diff.ratio()<.62:
        return
    ops=diff.get_opcodes()
    for k,(tag,a,_,start,_) in enumerate(ops):
        if tag=='equal' or a<2:
            continue
        for ty,_,b,_,end in ops[k:]:
            if ty=='equal':
                continue
            if b-a>5 or end-start>7:
                break
            if b>=len(x) or end-start<max(2,b-a+1):
                continue
            old,word=x[a:b],y[start:end]
            if old and (word[-1]==old[-1] or word[0]==old[0]):
                continue
            lead=next((n for n in range(min(a,start,7),0,-1) if x[a-n:a]==y[start-n:start]),0)
            tail=next((n for n in range(min(len(x)-b,len(y)-end,7),0,-1) if x[b:b+n]==y[end:end+n]),0)
            if lead>=2 and tail>=min(2,len(x)-b) and lead+tail>=4:
                yield (a,b,word),(lead,tail)


def proposals(text,heard):
    x=clean(text)
    if (len(heard)!=2 or not 7<=len(x)<=94 or not OPEN.fullmatch(text) or not HAN.fullmatch(x)
            or literal(text) or any(t.search(text) for t in (LITERAL,NOISE,SENSITIVE,REDIRECT,RISK))
            or any(not s or len(s)>156 or NOISE.search(s) or LITERAL.search(s) for s in heard)):
        return
    positions=[m.start()for m in re.finditer('[一-鿿]',text)]
    if len(positions)!=len(x):
        return
    options=defaultdict(dict)
    renders=[clean(v) for v in heard]
    for idx,y in enumerate(renders):
        for key,position in compare(x,y):
            options[key][idx]=position
    for (a,b,word),source in sorted(options.items()):
        old=x[a:b]
        phrase=x[:a]+word+x[b:]
        if (len(phrase)>98 or CRITICAL.findall(x)!=CRITICAL.findall(phrase)
                or any(p.search(phrase)for p in (LITERAL,NOISE,SENSITIVE,REDIRECT,RISK,REPEATED))
                or any(p.search(s) for p in (UNCERTAIN,UNSAFE,PERSONAL,TITLE,POLAR,MODAL) for s in (word,old))
                or NAME_BEFORE.search(x[max(a-5,0):a]) or NAME_AFTER.match(x[b:b+6]) or old and PERSON.search(x[max(a-6,0):a])):
            continue
        if not old and not BRIDGE.fullmatch(word):
            continue
        if old and (len(old)<2 or len(word)<3 or len(word)-len(old)>3):
            continue
        # A strong alternative for a noun is not proof that the particle
        # tying it to its neighbour was never spoken.
        if old and FUNCTION.findall(old)!=FUNCTION.findall(word):
            continue
        left=x[a-2:a]
        right=x[b:b+2]
        n1,n2=positions[a],positions[b]
        if text[n1:n2]!=old or any(v in text[positions[a-1]+1:n1] for v in '。.!！？?；;'):
            continue
        if x.count(left+old+right)!=1:
            continue
        if (word.endswith(right) or old and word in x[max(0,a-3):b+3] or
                left+word+right in x or word.startswith(left)):
            continue
        if len(source)<2 and old:
            other=renders[1-next(iter(source))]
            common=word[1:]
            if not(len(word)>=4 and common+right in other and other.count(common+right)==1
                   and common+right not in x):
                continue
        # Existing boundaries stay on the same side of the spoken anchor.
        if not old and re.fullmatch('什么的|之类的?|的话',word):
            n1=n2=positions[a-1]+1
        out=text[:n1]+word+text[n2:]
        if clean(out)==phrase:
            yield Piece(a,b,word,old,left,right,len(source),out,x,phrase,bool(old))


def pieces(pcm,lo,hi):
    signal=np.frombuffer(pcm,'<i2')
    for i,(l,r,tempo,method,pad) in enumerate(((900,-30,1.,0,2110),(1550,-25,.947,1,5240),(540,45,.887,2,3190),(2300,90,.98,3,6300),
                                                    (-25,920,1.,0,2450),(30,1540,.94,1,4580),(75,670,.88,2,5650),(10,2280,1.04,3,3920),
                                                    (520,610,.92,0,1970),(980,1050,1.,1,4500),(1520,1380,.978,2,3900),(1940,2020,.904,3,6500))):
        a=max(0,(lo-l)*16);b=min(len(signal),(hi+r)*16)
        if b-a<2200:continue
        region=signal[a:b]
        if method&1:region=balance(region)
        if method&2:region=clean_wave(region)
        if i in (3,7,11):region=elongate(region,.78,240)
        w0=waveform(region,tempo,pad)
        if w0:yield i,w0


def reduced(text,proposal,evidence,offset,wins,spoken,mask_gain,*,ending=None):
    """Recover a softly spoken connective missed by the local CTC decoder.

    Restrict this path to clause-final continuations in continuous speech.
    The caller has already identified a contiguous phone sequence on the
    original wave or a shifted wave. All six displaced mask controls and
    at least three free local transcripts must corroborate this exact join.
    """
    c=proposal
    if (c.caution or c.trailing or c.left!=c.right or c.anchors<9 or
            min(len(c.compare_left),len(c.compare_right))<3 or
            not 3<=len(c.word)<=5 or not BRIDGE.fullmatch(c.word)
            or c.support<1 or c.strength<.53 or c.matched<2
            or evidence['nearSequence']<3 or evidence['focused']<3 or
            evidence['phaseAnchored']!=6 or evidence['phaseConfirm']<4
            or evidence['maskedDrop']<18 or evidence['languageScore']<1.
            or evidence.get('specific',0)<8 or evidence.get('spatialVotes')!=6
            or len(offset)!=6 or len(wins)!=6 or len(spoken)!=6 or len(mask_gain)!=6):
        return False
    vectors=np.asarray([offset,wins,spoken,mask_gain],dtype='d')
    if (not np.isfinite(vectors).all() or min(mask_gain)<6 or min(offset)<=2 or
            np.median(spoken)<1. or (min(wins)<-8. or min(spoken)<-8.) and not ending):
        return False
    x,y=clean(text),clean(c.proposed)
    if not 7<=len(x)<=94 or not OPEN.fullmatch(text) or not HAN.fullmatch(x):
        return False
    if (any(t.search(s) for t in (RISK,REDIRECT,NOISE,LITERAL,SENSITIVE,REPEATED)for s in (text,c.proposed))
            or literal(text) or c.word in x or CRITICAL.findall(x)!=CRITICAL.findall(y)):
        return False
    a=c.left
    return bool(3<=a<=len(x)-3 and y==x[:a]+c.word+x[a:] and
                x.count(x[a-2:a+2])==1 and not PERSONAL.search(x[a-1:a+1]) and
                not (POLAR.search(c.word) or UNSAFE.search(c.word)))



def isolated_ending(editor,rec,track,raw,c,scores):
    """Localize a weak suffix without relying on completion of a familiar phrase.

    Compare the full clause end with both stopping and saying just the
    prefix. The displacement controls of the last character should still
    prefer the ending when an adjacent sound is removed.
    """
    from listen19 import moment
    z=repeatloss19.validate(scores)
    if (not z or not re.fullmatch(r'(?:什么|之类|那样|这样)的',c.word)
            or c.trailing or c.caution or c.left!=c.right or len(c.compare_left)<8
            or c.strength<.54 or c.support<1 or c.matched<2):
        return
    full,lift,spoken,side=z
    if (sum(v>0 for v in full)<4 or np.median(full)<2. or min(full)<-18. or
            np.partition(full,1)[1]<-6. or min(lift)<12. or np.median(lift)<25. or
            min(side)<6. or np.median(side)<10.):
        return
    x=c.compare_left+c.compare_right
    path=dict(track.hypotheses(x)[2])
    if c.left not in path or c.left-8 not in path or c.left-1 not in path:
        return
    k=path[c.left-8]
    l=max(0,round((moment(track.events[k])+moment(track.events[k-1]))/32)) if k else 0
    right=round(moment(track.events[path[c.left]])/16)
    r=max(c.end+30,right-75)
    if not (400<c.start-l<4000 and c.end+35<=right and r<=len(raw)//32):
        return
    clip=waveform(np.frombuffer(raw[l*32:r*32],'<i2'),1.,3072)
    if not clip:
        return
    a,b=c.start-l+192,c.end-l+192
    s=c.compare_left[-8:]
    y=s+c.word+'。'
    # At the cut itself the right-hand flank can fall beyond the last
    # sample. Require five usable contrasts plus *all* six on the original
    # recording and on the final phone, with positive local support.
    base=repeatloss19.validate(editor.attribution(rec.models,clip,s+'。',y,a,b,phases=True),min_flanks=5)
    if not base:
        return
    gain,lift,_,local=base
    if (np.median(gain)<.5 or np.sum(gain>0)<3 or min(gain)<-9. or
            np.median(lift)<18. or np.sum(lift>10.)<5 or np.median(local)<8. or np.sum(local>0)<5):
        return
    edge=b-round((b-a)/len(c.word))
    alt=repeatloss19.validate(editor.attribution(rec.models,clip,s+c.word[:-1]+'。',y,edge,b,phases=True))
    if not alt:
        return
    g,d,_,v=alt
    if min(g)>3. and np.median(d)>4. and np.sum(d>2.)>=5 and min(v)>0. and np.median(v)>1.5:
        return dict(endingProof=1,localEnding=round(float(np.median(d)),3),
                    endingControl=round(float(np.median(v)),3))


def valid_location(instance,c,review):
    """The detector supplies *where*. Neither score is permission to edit."""
    a,b=c.a,c.b
    if instance.x!=c.before or b>=len(instance.spans) or a<2:
        return
    spots=instance.spans[a:b+1]
    lo,hi=spots[0].start,spots[-1].stop
    if not 220<=hi-lo<=1450 or max(s.concurrent for s in spots)>.24:
        return
    valid=[j for j in range(a,b+1) if j in instance.valid]
    if not valid:
        return
    gap=float(review[valid,1].max())
    mismatch=float(review[valid,2].max())
    corr=float(review[valid,3].max())
    first=float(instance.first[valid,1].max())
    if c.replacement:
        repeated=c.before.count(c.old)>1
        if (mismatch<.83 or c.votes==1 and (gap<.61 or corr<.56)
                or not repeated and gap<.62):
            return
    else:
        if (c.votes!=2 or gap<.71 or corr<.47 or first<.45
                or spots[0].left!=a or spots[0].right!=b or spots[0].certainty<.66):
            return
    return lo,hi,dict(localGap=round(gap,4),localMismatch=round(mismatch,4),
                      initialGap=round(first,4),alternateGap=round(corr,4))


def clocks(tracks,c,lo,hi):
    """Require improvement on independent phase shifts, with speaker veto."""
    from listen19 import moment
    if len(tracks)!=len(PHASES)+1:
        return
    gains=[]
    complete=initial=0
    a=c.a
    start=a
    stop=a+len(c.word)
    times=[]
    for tr,(speed,pad,_) in zip(tracks,(ORIGINAL,*PHASES),strict=True):
        before=tr.likelihood(c.before)
        after=tr.likelihood(c.after)
        if before is None or after is None:
            return
        gains.append(after-before)
        side=getattr(tr,'simultaneous',None)
        if side is None:
            return
        mapping=dict(tr.hypotheses(c.after)[2])
        def timestamp(k):
            return round((moment(tr.events[k])-pad)*speed/16.)
        phones=[mapping[i] for i in range(start,stop) if i in mapping]
        if not phones:
            continue
        if any(timestamp(k)<lo-150 or timestamp(k)>hi+150 for k in phones):
            continue
        if any(float(side[tr.events[k].frame,:2].max())>.27 for k in phones):
            return
        initial+=int(any(tr.events[k].probability>=.40 for k in phones))
        if (len(phones)==len(c.word) and phones[-1]-phones[0]+1==len(phones)
                and min(tr.events[k].probability for k in phones)>=.21):
            complete+=1
            times.append((timestamp(phones[0]),timestamp(phones[-1])))
    if not np.isfinite(gains).all():
        return
    shifted=sum(q>0. for q in gains[1:])
    if c.replacement:
        if c.votes==1 and (min(gains)<3.5 or np.median(gains)<7. or initial<5):
            return
        if (initial<2 or shifted<4 or np.median(gains)<1.8 or min(gains)<-5. or
              gains[0]<1 and c.before.count(c.old)<2):
            return
    elif (complete<3 or shifted<4 or np.median(gains)<3. or
          any(max(col)-min(col)>170 for col in zip(*times))):
        return
    return dict(fullPhones=complete,phaseSupport=shifted,
                phoneScore=round(float(np.median(gains)),3))


def vote(c,pairs,others):
    """Check the left release, right onset and the entire join separately."""
    if len(pairs)!=12 or len(others)!=8:
        return
    v=[clean(t) if 0<len(t)<142 and not NOISE.search(t) else '' for t in (*pairs,*others)]
    left=c.left+c.word
    right=c.word+c.right
    patch=c.left+c.word+c.right
    old=c.left+c.old+c.right
    a=sum(s.count(left)==1 for s in v[:4])
    b=sum(s.count(right)==1 for s in v[4:8])
    mid=sum(s.count(patch)==1 for s in v[8:12])
    hits=sum(s.count(patch)==1 for s in v[12:])
    conflict=sum(old in s for s in v[8:])
    if a<3 or mid<2 or hits<4 or conflict>1:
        return
    if c.replacement:
        if c.votes==1 and (b<3 or mid<3 or hits<6 or conflict):
            return
        if b<2 and (not b or repeatloss19.kind(c)!='contrast' or mid+hits<7 or conflict):
            return
    elif b<3 or mid+hits<8:
        return
    return dict(leftVotes=a,rightVotes=b,alignedViews=mid+hits,localConflicts=conflict)


def verify(editor,rec,track,text,pcm,scan,review,heard,tracks,trace):
    if len(heard)!=2 or not isinstance(text,str) or len(text)>132:
        return
    options=[]
    for c in proposals(text,heard):
        point=valid_location(scan,c,review)
        if point:
            options.append((c,*point))
    if len(options)!=1:
        return
    c,lo,hi,proof=options[0]
    if not 0<lo<hi<=len(pcm)//32:
        return
    if not tracks:
        segments=list(audio_views(pcm))
        if len(segments)!=len(PHASES):
            return
        tracks=[track,*editor.shifted(rec.models,segments)]
    aligned=clocks(tracks,c,lo,hi)
    if not aligned:
        return
    pre=[u for _,u in pieces(pcm,lo,hi)]
    near=list(excerpts(pcm,Suspect((lo+hi)//2,lo,hi,.9,.1)))
    if len(pre)!=12 or len(near)!=8 or len(set(pre+near))<19:
        return
    left=[rec.decode(t) for t in pre[:4]]
    trace['windows']=trace.get('windows',0)+4
    if sum(c.left+c.word in clean(s) for s in left)<3:
        return
    sides=[*left,*[rec.decode(t)for t in pre[4:]]]
    both=[rec.decode(t)for t in near]
    trace['windows']+=16
    evidence=vote(c,sides,both)
    if not evidence:
        return
    center=(lo+hi)//2
    start=max(lo+35,center-270)
    end=min(hi-25,center+300)
    if not 140<=end-start<=600:
        return
    scores=editor.attribution(rec.models,pcm,text,c.out,start,end,phases=True)
    if not scores:
        return text,dict(manual=1,incompleteCheck=1,reviewMs=[lo,hi])
    gains,mask,raw,flanks=scores
    if any(len(v)!=6 for v in (gains,mask,raw,flanks)):
        return
    delta=np.subtract(gains,mask)
    if not np.isfinite(np.asarray([gains,mask,raw,flanks,delta])).all():
        return
    wins=sum(g>0 for g in gains)
    slope=float(np.median(delta))
    control=float(np.median(flanks))
    extra={}
    if repeatloss19.kind(c):
        extra=repeatloss19.verify(editor,rec.models,track,pcm,c,lo,hi,aligned,evidence,scores)
        if not extra:
            return
    elif (wins<4 or np.median(gains)<.6 or min(gains)<-6. or slope<8. or control<4. or
            sum(v>1.5 for v in flanks)<4 or np.sum(delta>5.)<4):
        return
    return c.out,dict(accepted=1,detected=1,possibleMulti=int(len(c.word)-len(c.old)>=2),
                      added=len(c.word)-len(c.old),phraseEvidence=1,reviewMs=[max(0,lo-210),min(len(pcm)//32,hi+220)],
                      maskedDrop=round(slope,3),specific=round(control,3),phaseConfirm=wins,**proof,**aligned,**evidence,**extra)
