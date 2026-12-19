"""Certify a single reduced syllable with the shallow and deep speech heads.

The one-best recording and the frozen decoder propose a location. Only
then may a second and third whole-recording pass corroborate it. All
local ASR crops are decoded without a transcript. The counterfactual
checks use the same phoneme at the same frame on every waveform.
"""
from dataclasses import dataclass
import re
import numpy as np
from audio18 import clean,CRITICAL,NAME_BEFORE,NAME_AFTER
from choices19 import PERSON,POLAR
from unfold19 import RISK_WORDS,VALUE,OPERATOR,HEAD,ENTITY,WEAK
from weakword19 import STAKES
from clockwave19 import milliseconds

HAN=re.compile('[一-鿿]')
TERM=re.compile('金额|升级|剂量|余额|利率|合同|价格|退款|退货|药|医疗|治疗|手术|患|损伤|账号|到期|牌照|地址|银行卡|姓|签名|授权|协议|单价|配送|密码|审批|判决|操作|交易')
BAD=re.compile('[的地得嗯啊哎呃呀嘛吧哦啦呢哈着么了个这那儿说是对给好错谁把被有为成每上下进出前后多少大小率钱价买卖换退至从到向比起挺主正负真假于在和按该传同改发分日时秒点]|方位|法律|期间')
REPEAT=re.compile(r'(.{1,4})\1')
COMMAND=re.compile('就说[你您他她]|想说|只说|要说|他说|她说|让你|你就|说过|这句|冒充|建议|转达|回答|请说|或者|改口|别说|过会儿|据说')


@dataclass(frozen=True)
class Patch:
    i:int
    old:str
    word:str
    x:str
    y:str
    value:str
    frame:int


def candidates(ev,codec):
    """Consider a split top vote as a tie. Never enumerate a vocabulary."""
    p=0
    for j,t in enumerate(ev.tokens):
        start=p
        p+=len(HAN.findall(t))
        if not re.fullmatch('[一-鿿]{1,6}',t) or float(ev.scores[j,0])<-.95:continue
        # Rank order of equal logits can change with padding and batch size.
        # A tie proposes a check, never a tie-break in favor of an edit.
        for rank in range(2):
            score=float(ev.scores[j,rank])
            if score<-.95 or score<float(ev.scores[j,0])-.125:continue
            z=codec.piece(int(ev.ids[j,rank]))
            if z==t or not re.fullmatch('[一-鿿]{1,6}',z):continue
            k=0
            while k<min(len(t),len(z)) and t[k]==z[k]:k+=1
            if len(z)!=k+1:continue
            if len(t)==k+1:
                yield start+k,1,z[k]
            if z[k]in '是个说':
                yield start+k,0,z[k]


def bridge(x,i):
    return x[i-1:i+2]in ('就是说','这个是','那个是') or x[i-2:i+1]=='就是说'


def permits(text,value,x,y,i,j,word,units,index):
    from clockgate19 import safe_text
    if not safe_text(value) or any(q.search(value)for q in RISK_WORDS):return False
    if STAKES.search(value) or TERM.search(value):return False
    if CRITICAL.findall(x)!=CRITICAL.findall(y) or x.count(x[i-2:j+2])!=1:return False
    left=x[max(0,i-6):i]
    right=x[j:j+6]
    here=y[i-2:i+3]
    if (PERSON.search(left) or NAME_AFTER.search(right) or NAME_BEFORE.search(left) or
            any(m.search(here)for m in (HEAD,ENTITY,POLAR,REPEAT))):return False
    if i==j:
        if not bridge(y,i) or word not in '是说个':return False
        # A short discourse connector must start a new phrase. This avoids
        # turning a reported speech verb or a request into an explanation.
        k=i-(2 if word=='说'else 1)
        if k<1 or text[units[k].start-1]not in '，,。？！?!':return False
        if COMMAND.search(x[max(0,k-5):j+4]) or VALUE.search(here):return False
        if word=='个' and x[i-1:i+1] not in ('这是','那是'):return False
        if word=='说' and x[i-2:i]!='就是':return False
        if word=='是' and x[i-1:i+1]!='就说':return False
        return True
    old=x[i:j]
    if any(t.search(old+word)for t in (OPERATOR,WEAK,HEAD,VALUE,ENTITY,BAD,CRITICAL)):return False
    if VALUE.search(here) or CRITICAL.search(here) or TERM.search(text):return False
    get=index.words.get
    def weight(s):
        return max(get(s[a:b],0) for a in range(max(0,i-3),i+1)
                   for b in range(max(a+2,i+1),min(a+4,len(s))+1))
    # A lexical completion may not displace an established compound.
    return weight(x)==0 and weight(y)>=5


def match(t,y,i):
    pairs=t.hypotheses(y)[2]
    if len(pairs)<.7*len(y):return
    mapping=dict(pairs)
    if not all(k in mapping for k in range(i-1,i+2)):return
    start=mapping[i-1]
    if mapping[i+1]!=start+2:return
    a,b,c=t.events[start:start+3]
    if not (1<=b.frame-a.frame<=6 and 1<=c.frame-b.frame<=6):return
    if float(np.max(t.simultaneous[a.frame:c.frame+1,0]))>=.14:return
    if min(a.probability,c.probability)<.38:return
    return b


def find(track,text,ev,codec):
    x=clean(text)
    if not re.fullmatch('[一-鿿]{7,96}',x) or STAKES.search(text) or TERM.search(text):return
    units=track.alphabet.split(text)
    if len(units)!=len(x):return
    for i,width,w in candidates(ev,codec):
        j=i+width
        if i<2 or j+2>len(x):continue
        if not width and not bridge(x[:i]+w+x[i:],i):continue
        if units[j].start-units[i-1].end!=width:continue
        k=units[i].start
        y=x[:i]+w+x[j:]
        val=text[:k]+w+text[k+width:]
        if clean(val)!=y or not permits(text,val,x,y,i,j,w,units,track.alphabet.index):continue
        curr=match(track,y,i)
        if curr is None or curr.probability<(.79 if width else .55):continue
        if curr.phone not in track.alphabet.mapping.get(w,()):continue
        if width and curr.phone in units[i].alternatives:continue
        a=track.likelihood(x)
        b=track.likelihood(y)
        if a is None or b is None or b-a<(5. if width else .9):continue
        yield Patch(i,x[i:j],w,x,y,val,curr.frame)


def agreed(tap,editor,pcm,p):
    """Require deletion of both acoustic responses under targeted muting."""
    from relisten19 import mute
    from sonicpack19 import get
    center=milliseconds(p.frame)
    if center<420 or len(pcm)//32-center<430:return
    offsets=(0,-41,41,-272,272)
    waves=[pcm,*[mute(pcm,center+o-128,center+o+128)for o in offsets]]
    dual=get(tap,editor)
    late=tap.batch(waves)
    early=dual.read(waves)
    glyph=dual.symbols.find(p.word)
    if glyph<2:return
    a,b=p.frame-1,p.frame+2
    def peak(t,ch):
        ids=t.alphabet.mapping.get(ch,())
        if not ids:return -60.
        return float(t.logp[a:b,list(ids)].max())
    char=early[0][1]
    if p.old:
        previous=dual.symbols.find(p.old)
        if previous<2 or char[a:b,glyph].max()<char[a:b,previous].max()+4.:return
        if peak(early[0][0],p.old)>-6.:return
    elif char[a:b,glyph].max()<-.9:return
    response=np.asarray([[peak(u,p.word),peak(v,p.word)]for u,(v,_)in zip(late,early,strict=True)])
    intact=response[0]
    lost=response[1:4]
    control=response[4:]
    if not np.isfinite(response).all():return
    if p.old:
        if (intact.min()<-.3 or lost.max()>-3.2 or control.min()<-1. or
                char[a:b,glyph].max()<-6.):return
    elif (min(intact)<-.7 or intact[1]<-.4 or lost[0].max()>-2.2 or
            np.median(lost)>-2.4 or control.min()<-1.9 or control.mean()<-.8):return
    return float(np.median(control)-np.median(lost))


def stable(tap,pcm,p):
    from phase19 import audio_views
    clips=list(audio_views(pcm))
    if len(clips)!=5:return False
    count=0
    for t in tap.batch([pcm,*clips]):
        v=match(t,p.y,p.i)
        if not v or v.probability<(.69 if p.old else .46):continue
        a=t.likelihood(p.x);b=t.likelihood(p.y)
        count+=int(a is not None and b is not None and b-a>=(4. if p.old else .8))
    return count>=(6 if p.old else 5)


def independent(tap,pcm,p):
    from clockwave19 import isolated,clocks
    from microasr19 import read
    clips=list(isolated(pcm,p.frame,p.frame))
    masks=clocks(pcm,p.frame,p.frame)
    if len(clips)!=12 or not masks:return
    xs=p.x
    i=p.i
    j=i+len(p.old)
    def scores(waves):
        turns=read(tap.scorer,tap.extract.batch(waves),limit=23)
        valid=[clean(t.text)for t in turns if t.finished and '�' not in t.text]
        def count(w,n):
            q=xs[i-n:i]+w+xs[j:j+n]
            return sum(t.count(q)==1 for t in valid)
        return count(p.word,1),count(p.word,2),count(p.old,1)
    n,wide,old=scores([x[-1] for x in clips])
    if n<11 or wide<(8 if p.old else 6) or old:return
    side=[]
    for _,_,q in masks:
        z=list(isolated(q,p.frame,p.frame))
        if len(z)!=len(clips):return
        side.extend(z[k][-1]for k in (0,1,10))
    turns=read(tap.scorer,tap.extract.batch(side),limit=23)
    cue=xs[i-1]+p.word+xs[j]
    other=xs[i-1]+p.old+xs[j]
    seen=[t.finished and '�' not in t.text and cue in clean(t.text)for t in turns]
    unchanged=sum(t.finished and other in clean(t.text) for t in turns[6:])
    if sum(seen[:6])<3 or sum(seen[6:])>(2 if p.old else 1):return
    if not p.old and unchanged<4:return
    return n


def restore(editor,tap,track,rec,pcm,text,state,info,ev):
    from clockgate19 import packet_allowed
    if (info.get('manual') or info.get('reviewMs') or not packet_allowed(text,text,info)
            or not getattr(editor,'early',None)):return
    proposals=list(find(track,text,ev,tap.scorer.tokenizer))
    if len(proposals)!=1:return
    p=proposals[0]
    from audio18 import review
    packet=state.get('packet')
    if packet is None:packet=review(rec,pcm,initial=text)
    heard=packet['heard']
    if len(heard)!=3 or heard[0]!=text:return
    j=p.i+len(p.old)
    pattern=p.y[p.i-2:p.i+3]
    former=p.x[p.i-2:j+2]
    if any(not isinstance(t,str) or clean(t).count(pattern)!=1 or former in clean(t)for t in heard[1:]):return
    if not stable(tap,pcm,p):return
    loss=agreed(tap,editor,pcm,p)
    if loss is None or loss<2.:return
    local=independent(tap,pcm,p)
    if not local:return
    center=milliseconds(p.frame)
    evidence=dict(detected=1,accepted=1,review=1,verifiedWord=1,added=int(not p.old),
                  syllableVerified=1,syllableVotes=local,syllableDrop=round(loss,3),
                  position=p.i,reviewMs=[max(0,center-770),min(len(pcm)//32,center+790)])
    return p.value,dict(info,**evidence)

