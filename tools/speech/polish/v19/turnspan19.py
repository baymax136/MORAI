"""Single-turn edit plans. The only possible operations are keep, retract,
drop a repair marker, and move an unchanged complement after its new head.

These labels belong to a separate user-requested preview. A complete plan
includes the new value and all evidence that has to survive the edit. No
vocabulary generation, target text lookup, or transcript storage.
"""
import re
import numpy as np

KEEP,OUT,CUE,NEW,REASON,TRAIL=range(6)
SAME,DIRECT,MULTIPLE,REPEAT,IMPLICIT=range(5)
LABELS=6
CLASSES=5
REMOVE={OUT,CUE}
SPACE='，,、。！？；：;: .?!\t'
HAN=re.compile('[一-鿿A-Za-z0-9]')


def annotate(parts):
    source=[]
    tags=[]
    for label,word in parts:
        if not isinstance(word,str) or not 0<=label<LABELS:
            raise ValueError('Bad repair annotation')
        source.append(word)
        tags.extend([label]*len(word))
    return ''.join(source),tags


def intervals(tags,labels):
    idx=0
    while idx<len(tags):
        if tags[idx]in labels:
            end=idx+1
            while end<len(tags) and tags[end]in labels:
                end+=1
            yield idx,end
            idx=end
        else:
            idx+=1


def changes(source,tags,labels):
    return [source[a:b] for a,b in intervals(tags,labels)]


def render(text,tags):
    """Preserve original characters, punctuation, negation and evidence order.

    One marked tail may move. It must follow an old value and precede
    its replacement. An intervening explanation becomes a parenthesis
    after the corrected phrase. Keep every character of that explanation.
    """
    if len(text)!=len(tags):
        raise ValueError('Mismatched edit length')
    tail=list(intervals(tags,{TRAIL}))
    selected=list(intervals(tags,{NEW}))
    if len(tail)>1 or not selected or OUT not in tags:
        return
    last=selected[-1][1]
    suffix=''
    if tail:
        a,b=tail[0]
        if (not a or tags[a-1]!=OUT or b>selected[-1][0] or b-a>14 or
                any(c in SPACE for c in text[a:b])):
            return
        suffix=text[a:b]
    reasons=list(intervals(tags,{REASON}))
    if reasons:
        if len(reasons)>1 or reasons[0][1]>selected[-1][0]:
            return
        a,b=reasons[0]
        note=text[a:b]
        if not HAN.search(note) or note[0] in SPACE or note[-1] in SPACE:
            return
        suffix+='（'+note+'）'
    out=[]
    for j,(c,role)in enumerate(zip(text,tags),1):
        if role not in REMOVE and role not in (TRAIL,REASON):
            out.append(c)
        if j==last and suffix:
            out.append(suffix)
    y=''.join(out)
    return y if y and HAN.search(y) else None


def log_scores(scores):
    """Per-character roles and global classes in the same small transformer."""
    from spans19 import logprob
    if scores.shape[-1]!=LABELS+CLASSES or not np.isfinite(scores).all():
        raise ValueError('Bad speech plan')
    return logprob(scores[0,LABELS:]),logprob(scores[1:-1,:LABELS],-1)
