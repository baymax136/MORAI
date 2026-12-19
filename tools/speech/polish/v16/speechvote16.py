"""Adjudicate disagreements using in-utterance anchors, never a reference script."""
from collections import Counter
from difflib import SequenceMatcher
from phonetic13 import clean,evidence,HAN,PARTICLES,fixed,forbidden
from semantic15 import LITERAL,PROTECTED
from recovery16 import permitted
from loss16 import GLYPH,NO_INSERT
from thirteenth import assemble

def changes(x,alt):
    y=clean(alt)
    if forbidden(alt) or LITERAL.search(alt) or len(y)>94:return set()
    m=SequenceMatcher(None,x,y,autojunk=False)
    if m.ratio()<.82:return set()
    found=set()
    for tag,i,j,p,q in m.get_opcodes():
        if (tag!='replace' or not 1<=j-i<=2 or j-i!=q-p or min(i,p,len(x)-j,len(y)-q)<2):continue
        if x[i-2:i]!=y[p-2:p] or x[j:j+2]!=y[q:q+2]:continue
        a,b=x[i:j],y[p:q]
        if (not HAN.fullmatch(a+b) or fixed(a+b) or NO_INSERT.search(a+b)
            or set(a+b)&(PROTECTED|PARTICLES)):continue
        found.add((i,j,b))
    return found

def trusted(model,x,i,j,b):
    y=x[:i]+b+x[j:]
    if not permitted(x,y):return False
    model.load()
    if any(c not in model.vocab for c in x[i:j]+b):return False
    old=model.index.support(x,i,j)
    new=model.index.support(y,i,j)
    if old and new<old:return False
    ids=model.encode(x)
    ids[i+1:j+1]=[4]*len(b)
    masked,filled=model.predict([ids,model.encode(y)])
    score=[]
    for t in range(i,j):
        a,c=model.vocab[x[t]],model.vocab[y[t]]
        if a==c:continue
        if filled[t,c]<filled[t,a]+2:return False
        score.append(masked[t,c]-masked[t,a])
    return bool(score) and min(score)>(1.3 if new>=old+2 else 4.)

def reconcile(model,source,draft,segments,pcm,reviews,stats):
    # Only touch literal single segments. Other branches retain their timing and
    # repetition handling, and must never reinsert speech edited by the user.
    if (not segments or len(segments)!=1 or pcm is None or segments[0].get('truncated') or
        not 7<=len(source)<=86 or forbidden(source) or LITERAL.search(source)
        or assemble(source,segments,{}) is None or stats.get('omissionRestored')):return draft
    x=clean(source)
    if not HAN.fullmatch(x) or len(x)<7:return draft
    items=evidence(segments,pcm,reviews,Counter()).get(0)
    if not items:return draft
    a,b=items
    surface=clean(draft)
    if surface!=x:
        # Two independent perturbations agreeing with the initial draft can
        # defer a speculative spelling edit. Preserve deliberate restart edits.
        if (len(x)!=len(surface) or clean(a)!=x or clean(b)!=x or not stats.get('fromReading')
            or stats.get('semanticEdits') or not permitted(draft,source)):return draft
        where=[i for i in range(len(x)) if x[i]!=surface[i]]
        if len(where)!=1:return draft
        k=where[0]
        if model.index.support(surface,k,k+1)>model.index.support(x,k,k+1)+3:return draft
        pos=[m.start() for m in GLYPH.finditer(draft)][k]
        stats['acousticVeto']=1
        return draft[:pos]+x[k]+draft[pos+1:]
    slots=changes(x,a)&changes(x,b)
    if len(slots)!=1:return draft
    i,j,target=slots.pop()
    positions=[m.start() for m in GLYPH.finditer(draft)]
    l,r=positions[i],positions[j-1]+1
    if draft[l:r]!=x[i:j] or not trusted(model,x,i,j,target):return draft
    out=draft[:l]+target+draft[r:]
    if not permitted(draft,out):return draft
    stats['voiceRevision']=1
    return out
