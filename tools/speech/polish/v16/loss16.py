"""Optional stream repair, only when the caller observed a decoder dropout
and retained the full microphone buffer. Never infer this flag from prose."""
from collections import Counter
from difflib import SequenceMatcher
from semantic15 import LITERAL
from recovery16 import permitted
from phonetic13 import evidence,clean,forbidden,HAN,fixed
from thirteenth import assemble,FAIL
import re
import numpy as np

GLYPH=re.compile('[一-鿿A-Za-z0-9]')
NO_INSERT=re.compile('不|没|未|勿|无|别|禁止|取消|再也|需要|必须|可[以能]|只|请|发送|同意|确认|删除|移除|授权|拒绝|增加|减少|支持|支付|转账|他|她|它|你|我|您|咱')
BREAK=re.compile('[\\r\\n。？！?!；;]')

def proposals(x,other,tail):
    """One *local* edit, agreed on independently of any other words in the turn."""
    y=clean(other)
    if not y or len(y)>100 or LITERAL.search(other) or forbidden(other):return set()
    seq=SequenceMatcher(None,x,y,autojunk=False)
    if seq.ratio()<.70:return set()
    offsets=[m.start() for m in GLYPH.finditer(other)]
    options=set()
    for op,i,j,a,b in seq.get_opcodes():
        if op not in ('insert','replace') or not 1<=b-a-(j-i)<=4 or j-i>2 or b-a>5:continue
        if tail:
            if j!=len(x) or b!=len(y) or min(i,a)<4:continue
        elif i<2 or min(len(x)-j,len(y)-b)<2 or x[j:j+2]!=y[b:b+2]:continue
        left=4 if tail else 2
        if a<left or x[i-left:i]!=y[a-left:a]:continue
        if x.count(x[i-left:j+2])!=1:continue
        if BREAK.search(other[offsets[a-1]:offsets[b-1]+1]):continue
        z=y[a:b]
        if (not HAN.fullmatch(z) or fixed(z) or NO_INSERT.search(z) or fixed(x[i:j])
            or NO_INSERT.search(x[i:j]) or not permitted(x,x[:i]+z+x[j:])):continue
        if y[a-1]==z[0] or z[-1]==y[b:b+1]:continue
        options.add((i,j,z))
    return options

def certify(rec,x,i,j,z,tail):
    rec.load()
    if any(c not in rec.vocab for c in z):return False
    remaining=x[:i]+x[j:]
    raw,new=rec.fill(remaining,[(i,len(z))])
    positions=np.arange(len(z)),[rec.vocab[c] for c in z]
    p=np.maximum(raw[positions],new[positions])
    gm=float(np.exp(np.log(p.clip(1e-12)).mean()))
    tied=rec.attached(remaining,i,z)>=5
    score=rec.consistency(remaining,i,z) if len(z)>1 else gm
    # A complete independent sentence must not grow out of a pause.
    if tail:
        return (tied and (gm>.001 or score>.015)) or (score>.2 and gm>.05)
    # Both inside anchors survive. A low-probability spelling must be
    # supported by a third signal, either the lexicon or gap locator.
    if score>.06 or gm>.025 or (tied and score>.001):return True
    _,states=rec.hidden([rec.encode(remaining)])
    loc,_=rec.boundaries([s[0] for s in states])
    return loc[i]>=1 and (gm>.0001 or score>.002)

def repair(rec,source,draft,segments,pcm,reviews,stats):
    if not isinstance(segments,(tuple,list)) or not segments or len(segments)>160 or pcm is None:return draft
    if not reviews or LITERAL.search(source) or forbidden(source) or assemble(source,segments,{}) is None:return draft
    heard=evidence(segments,pcm,reviews,Counter())
    for k,(a,b) in list(heard.items())[:3]:
        seg=segments[k]
        if seg.get('truncated') is not True or seg.get('loss') not in ('internal','tail'):continue
        x=clean(seg['text'])
        if not 6<=len(x)<=84 or clean(source).count(x)!=1:continue
        tail=seg['loss']=='tail'
        both=proposals(x,a,tail)&proposals(x,b,tail)
        if len(both)!=1:continue
        i,j,z=both.pop()
        if re.match('先生|女士|经理|主任|医生|老师|同学|教授|律师|总监',x[j:]):continue
        here=clean(draft)
        if here.find(x)<0 or here.find(x)!=here.rfind(x):continue
        start=here.find(x)
        idx=[m.start() for m in GLYPH.finditer(draft)]
        l=idx[start+i-1]+1
        r=idx[start+j-1]+1 if j>i else l
        if draft[l:r]!=x[i:j] or (not tail and idx[start+j]!=r):continue
        if any(c in '嗯呃啊嘛呀哦' for c in z):continue
        stats['streamChecks']=stats.get('streamChecks',0)+1
        if not certify(rec,x,i,j,z,tail):continue
        full=draft[:l]+z+draft[r:]
        if not permitted(draft,full):continue
        n=len(z)-(j-i)
        for field,count in [('streamRecovered',1),('streamCharacters',n),('streamMulti',int(n>=2))]:
            stats[field]=stats.get(field,0)+count
        draft=full
    return draft
