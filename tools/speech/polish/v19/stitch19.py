"""Local additions to submitted drafts when other parts of the sentence differ.

The draft need not come from a specific recognizer. A block boundary is not
an input. Keep all existing characters in order, and bind the insertion to
the original time base with both adjacent speech and CTC likelihood.
"""
from collections import Counter,defaultdict
from dataclasses import dataclass
from difflib import SequenceMatcher
import re

from alignment19 import LATIN
from audio18 import clean,GLYPH,NOISE,NAME_BEFORE,NAME_AFTER
from bridge19 import risk
from listen19 import moment,waveform
from support19 import SENSITIVE,UNCERTAIN,false_start
import numpy as np

STOP=re.compile(r'否|毕竟|并且|可能|同时|才|还能|要不要|不|没|别|应当|只是|那么|我|他|你|她|咱|应该|需要|同意|'
                r'修改|地址|其他|取代|付|银行|价格|名字|号码|身份证|医院|医生|药|可不|必须|能够|才行|都要|'
                r'起来先|直接|要先|去找|今天|明天|下周|以后|前天|几[天周月年时日点]|只需|然后再|一定|'
                r'[零〇壹贰叁肆伍陆柒捌玖拾佰仟一二三四五六七八九十百千万亿两\dA-Za-z]')
PUNCT=re.compile(r'[，,。、；; \t]{0,3}')
PARTICLE=re.compile('(?:呃|嗯|啊|哈|哦|欸|唔|嗨|哎|啊呀|嘛|嘿|唉|呀|就是|这个|那个|的|对){1,6}')
HAN=re.compile('[一-鿿]+')


@dataclass(frozen=True)
class Candidate:
    i:int
    phrase:str
    left:int
    right:int
    answer:str
    punctuation:str
    blocked:bool


def alignments(text,heard):
    x=clean(text)
    if (len(heard)!=3 or not 7<=len(x)<=128 or len(text)>160 or
            '\n' in text or NOISE.search(text)):
        return
    seen=defaultdict(dict)
    for n,view in enumerate(heard):
        if not view or len(view)>235 or NOISE.search(view):
            return
        y=clean(view)
        if not y or abs(len(y)-len(x))>max(18,.32*len(x)):
            return
        matcher=SequenceMatcher(None,x,y,autojunk=False)
        if matcher.ratio()<.72:
            return
        prev=[m.start() for m in GLYPH.finditer(view)]
        if len(prev)!=len(y):
            return
        for kind,i,j,a,b in matcher.get_opcodes():
            if kind!='insert' or not (2<=b-a<=10 and 0<i<len(x) and 0<a<b<len(y)):
                continue
            word=y[a:b]
            if not HAN.fullmatch(word) or PARTICLE.fullmatch(word):
                continue
            left=right=0
            while left<min(i,a,13) and x[i-left-1]==y[a-left-1]:
                left+=1
            while right<min(len(x)-j,len(y)-b,13) and x[i+right]==y[b+right]:
                right+=1
            if min(left,right)<1 or left+right<8:
                continue
            passage=view[prev[a-1]+1:prev[b]]
            if clean(passage)!=word:
                continue
            seen[i,word][n]=(left,right,passage)
    positions=[m.start() for m in GLYPH.finditer(text)]
    if len(positions)!=len(x):
        return
    for (i,word),sources in seen.items():
        if len(sources)!=3:
            continue
        left=min(l for l,r,v in sources.values())
        right=min(r for l,r,v in sources.values())
        if left+right<9 or min(left,right)==1 and max(left,right)<9:
            continue
        a,b=positions[i-1]+1,positions[i]
        punctuation=text[a:b]
        if not PUNCT.fullmatch(punctuation) or x.count(x[i-2:i+2])!=1 or i<2 or i+2>len(x):
            continue
        before,after=x[:i],x[i:]
        target=before+word+after
        if (false_start(before,word,after) or word in x[max(0,i-8):i+8]
                or any(target[p:p+m]==target[p+m:p+2*m] for m in range(1,8)
                       for p in range(max(0,i-2*m+1),min(i+len(word),len(target)-2*m+1)))):
            continue
        blocked=bool(risk(x,target,i,i,word) or UNCERTAIN.search(word) or STOP.search(word) or
                     SENSITIVE.search(text) or NAME_BEFORE.search(before[-4:]) or NAME_AFTER.match(after[:4]))
        # Existing punctuation stays in place unless all three whole views
        # supply the same soft punctuation inside the new local span.
        local=Counter(v for l,r,v in sources.values()).most_common(1)[0]
        if local[1]==3 and re.fullmatch('[，,]?[一-鿿]+[，,。]?',local[0]) and punctuation:
            span=local[0]
        else:
            span=word+punctuation
        answer=text[:a]+span+text[b:]
        if clean(answer)!=target:
            continue
        yield Candidate(i,word,left,right,answer,punctuation,blocked)


def timebox(track,text,c):
    units,_,pairs=track.hypotheses(c.answer)
    if len(pairs)<max(7,.60*len(units)):
        return
    at=next((i for i,u in enumerate(units) if len(clean(c.answer[:u.start]))==c.i),None)
    if at is None or at<1 or at+len(c.phrase)>=len(units):
        return
    high=at+len(c.phrase)
    if any(u.number or u.phone in (LATIN,-1) for u in units[at-1:high+1]):
        return
    path=dict(pairs)
    if at not in path or high-1 not in path:
        return
    ia,ib=path[at],path[high-1]
    stamps=track.events
    if ib-ia+1!=high-at or any(path.get(i)!=ia+i-at for i in range(at,high)):
        return
    near_left=any(path.get(at-k)==ia-k for k in (1,2))
    near_right=any(path.get(high+k)==ib+k+1 for k in (0,1))
    if (not near_left or not near_right or ia<1 or ib>=len(stamps)-1):
        return
    probabilities=[t.probability for t in stamps[ia:ib+1]]
    avg=sum(probabilities)/len(probabilities)
    weak=min(probabilities)
    if weak<.36 or avg<.69:
        return
    a=max(moment(stamps[ia])-2560,(moment(stamps[ia-1])+moment(stamps[ia]))//2)//16
    b=min(moment(stamps[ib])+3520,(moment(stamps[ib])+moment(stamps[ib+1]))//2)//16
    if not 60*len(c.phrase)<=b-a<=430*len(c.phrase):
        return
    x,y=track.likelihood(text),track.likelihood(c.answer)
    if x is None or y is None or y-x<max(5.,2.6*len(c.phrase)):
        return
    return a,b,round(y-x,3),round(avg,4),round(weak,4)


def validate(track,text,raw,heard,recognizer):
    """A local insertion only. Nearby roles, scope and every other edit are frozen."""
    choices=[]
    for c in alignments(text,heard):
        evidence=timebox(track,text,c)
        if evidence:
            choices.append((c,evidence))
    if len(choices)!=1:
        return
    c,(lo,hi,gain,mean,weak)=choices[0]
    length=len(raw)//32
    if not 0<=lo<hi<=length:
        return
    info=dict(detected=1,possibleMulti=1,multi=1,localSeam=1,agreement=3,ctcGain=gain,
              phoneMean=mean,phoneMin=weak,reviewMs=[max(0,lo-310),min(length,hi+310)])
    if c.blocked:
        return text,dict(info,manual=1,important=1)
    x=clean(text)
    yes=0
    signal=np.frombuffer(raw,'<i2')
    for pad,span,tempo in ((2144,1700,1.),(3136,2380,.954),(4256,1390,1.035)):
        start=max(0,lo-span)
        stop=min(length,hi+span)
        piece=waveform(signal[start*16:stop*16],tempo,pad)
        if piece is None:
            continue
        v=clean(recognizer.decode(piece))
        left=min(c.left,2)
        right=min(c.right,2)
        target=x[c.i-left:c.i]+c.phrase+x[c.i:c.i+right]
        yes+=int(v.count(target)==1)
        if yes>=2:
            break
    if yes>=2 and min(c.left,c.right)>=2 and mean>=.80 and weak>=.5 and gain>=max(8.,3.4*len(c.phrase)):
        return c.answer,dict(info,accepted=1,added=len(c.phrase),localVotes=yes)
    if yes>=1:
        return text,dict(info,manual=1,localVotes=yes)
