"""Route unmodified native drafts. No edits, transcript cache or additional weights.

Short Chinese turns with no cross-clause links may skip the general-purpose text
generator. Every acoustic check still runs on the original words. An
uncertain homophone, uncovered phone run, cross-sentence mention, unsupported
input or explicit request for a full pass takes the ordinary route.
"""
import os
import re

import numpy as np

from phonetic13 import clean
from audio18 import LITERAL

CHINESE=re.compile(r'[一-鿿]+(?:[，、,。！？!?][一-鿿]+)*[。！？!?]?')
LINK=re.compile(r'前[面头者]|后[者面]|提到|刚才|是指|也叫|同一|指的|这里说|全名|这个词|'
                r'不对|不是说|听[错清]|说[反错]|更正|我念|一[个句]字|专有|称为|怎么写|'
                r'名字|人名|地名|同音|字符|相同|有区别|简称|不要改|别帮|原来那|上次的|上一句|'
                r'保留|假[如设]|合同|过敏|服用|药|密码|汇款|金额|账号|银行|地址|处方|证件|转账|指令')
IGNORE=set('一二三四五六七八九十两的地得了吧吗呢啊嗯呃呀哪么就都更很最还又那这之于在是也能要才不曾没有和我咱你您他她它给来去做说啦呢哈哦人个着把里')
PHRASE=re.compile(r'[一-鿿]{2,}')


def linked(text,index=None):
    """A repeated pair of content characters on both sides of an
    internal deletion is a reason to keep the larger editor awake."""
    parts=PHRASE.findall(text)
    if len(parts)<2:return False
    # Repetition alone (e.g. pronouns and fillers) gives no grounds to
    # rewrite a transcription. A differing homophone near a repeated
    # anchor is a real spelling candidate, including at a clause edge.
    def positions(part):
        for i,c in enumerate(part):
            for typ,p in (('L',part[max(0,i-2):i]),('R',part[i+1:i+3]),
                          ('M',part[i-1:i]+part[i+1:i+2])):
                if len(p)==2:yield (typ,p),c
    seen={}
    for part in parts:
        values=list(positions(part))
        for anchor,c in values:
            if any(z!=c and (index is None or index.distance(c,z)<=1.) for z in seen.get(anchor,())):
                return True
        for anchor,c in values:
            seen.setdefault(anchor,set()).add(c)
    for j,current in enumerate(parts):
        n=len(current)
        if n<2:continue
        for earlier in parts[:j]:
            if len(earlier)<4:continue
            common=set(current).intersection(earlier).difference(IGNORE)
            if len(common)<2:continue
            for i in range(n-1):
                a,b=current[i:i+2]
                if a not in common or b not in common:continue
                p=earlier.find(a)
                while p>=0:
                    if b in earlier[p+2:p+10]:
                        return True
                    p=earlier.find(a,p+1)
    return False


def potential(track,text,x):
    if track is None or not getattr(track,'events',None):
        return True
    units,gaps,pairs=track.hypotheses(text)
    if len(units)!=len(x) or not pairs:
        return True
    # A missing phrase is especially plausible when the primary
    # CTC path has extra labels in a well aligned neighbourhood.
    return any(h.missing>=2 and h.a==h.b and h.before>=1 and h.after>=1
               for h in gaps)


def conflict(model,x):
    """One shared forward pass. Compare likely spelling competitors only.

    Use original character logits, without changing the array returned
    by the encoder. The predicted words are never transcribed here.
    """
    ids=model.encode(x)
    if len(ids)!=len(x)+2 or any(c<5 for c in ids[1:-1]):
        return True
    values=model.hidden([ids])[0][0,1:-1]
    rows=np.arange(len(x))
    own=values[rows,ids[1:-1]]
    best=values.argmax(1)
    if np.any(values[rows,best]-own>4.):
        return True
    # Include runner-up confusion even if the most likely answer is to
    # copy the source glyph. Keep the same masked test in the full branch.
    for i,c in enumerate(x):
        if c in IGNORE:
            continue
        scores=values[i]
        if best[i]!=ids[i+1] and model.index.distance(c,model.inv[best[i]])<=1:
            return True
        candidate=np.flatnonzero(scores>=own[i]-3.75)
        if len(candidate)>24:
            return True
        if any(j!=ids[i+1] and model.index.distance(c,model.inv[j])==0 for j in candidate):
            return True
    return False



def early(track,text,raw,full):
    """Move work the downstream acoustic checks would ask for ahead of
    the editor. The main pass still owns every threshold and decision.
    No trigger here ever promotes a spelling or a candidate.
    """
    if not track.events or full or os.environ.get('MORAI_POLISH_SCHEDULE')=='0':
        return False
    import tempo19,rapid19,phase19,quorum19,coalesce19
    ms=len(raw)//32
    if (any(tempo19.zones(track,text,ms,False)) or any(quorum19.locate(track,text))
            or any(coalesce19.regions(track,text))):
        return True
    return bool(phase19.eligible(track,text,raw,False)
                and (any(rapid19.zones(track,text,ms)) or phase19.fading(track,text,raw)))


def select(editor,text,track,context='',terms=(),*,full=False):
    def standard():
        return editor.analyze(text,context=context,terms=terms)
    if (full or context or terms or not isinstance(text,str) or len(text)>90
            or not CHINESE.fullmatch(text)
            or LITERAL.search(text) or LINK.search(text) or linked(text,getattr(editor,'index',None))
            or os.environ.get('MORAI_POLISH_ROUTE')=='0'
            or not getattr(editor,'faithful',False) or not hasattr(editor,'heads')
            or getattr(getattr(getattr(editor,'semantic',None),'provider',None),'device','')!='cuda'):
        return standard()
    x=clean(text)
    if not 3<=len(x)<=86 or potential(track,text,x):
        return standard()
    if conflict(editor.semantic.load(),x):
        return standard()
    # Do not invent a filler-removal preview or say any correction was
    # accepted. Other paths (free text, reference, spelling & audio) are
    # independent. All acoustic and time-local evidence remains enabled.
    return text,dict(nativeKept=1)

