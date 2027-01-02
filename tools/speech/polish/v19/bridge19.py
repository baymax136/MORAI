"""Acoustically localized repair when an external draft may have lost a packet."""
import re
from difflib import SequenceMatcher
from support19 import SENSITIVE,REPEATED,false_start,time_span
from audio18 import clean,patch,HAN,CRITICAL,VALID,LITERAL,SOFT,GLYPH,NAME_BEFORE,NAME_AFTER,NOISE,activity,signature


def span(x,y):
    """One local seam, allowing an interrupted syllable at either end."""
    i=j=0
    while i<len(x) and i<len(y) and x[i]==y[i]:
        i+=1
    while i+j<len(x) and i+j<len(y) and x[-j-1]==y[-j-1]:
        j+=1
    return i,len(x)-j,y[i:len(y)-j]


# Quantities, pronouns or polarity require review even if the model is certain.
# Distinguish ordinary lexical uses inside compounds from the isolated marker.
LEXICAL=re.compile(r'特别|区别|类别|告别|级别|识别|分别|单一|统一|一般|一致|业已|无论')


def anchors(s):
    return CRITICAL.findall(LEXICAL.sub('_',s))


def risk(x,y,i,j,word):
    return (anchors(x)!=anchors(y) or LITERAL.search(y) or SENSITIVE.search(word)
            or NAME_BEFORE.search(x[max(0,i-4):i]) or NAME_AFTER.match(x[j:j+4])
            or NAME_BEFORE.search(word) or NAME_AFTER.search(word)
            or re.search('[0-9A-Za-z零〇二三四五六七八九十百千万亿两]',x[max(0,i-1):j+1]))


def locality(track,text,output,regions,*,strict=True):
    x,y=clean(text),clean(output)
    i,j,word=span(x,y)
    if (not word or j-i>3 or not HAN.fullmatch(x[i:j]+word) or
            false_start(x[:i],word,x[j:]) or REPEATED.search(y) or NOISE.search(y)):
        return
    if strict and risk(x,y,i,j,word):
        return
    before=track.likelihood(text)
    after=track.likelihood(output)
    if before is None or after is None:
        return
    units=track.alphabet.split(text)
    widths=[0]
    for unit in units:
        widths.append(widths[-1]+len(unit.value))
    if i not in widths or j not in widths:
        return
    start,stop=widths.index(i),widths.index(j)
    delta=len(y)-len(x)
    for region in regions:
        if region.left>stop+1 or region.right<start-1:
            continue
        if abs(delta-(region.width-(region.right-region.left)))>max(1,delta*.4):
            continue
        gain=after-before
        if gain>=max(3.,1.65*delta):
            return dict(ctcGain=round(gain,3),reviewMs=time_span(track,region.start,region.end),
                        localized=1,interruptedCharacters=j-i)


def splice(text,i,j,word):
    pos=[m.start() for m in GLYPH.finditer(text)]
    a=pos[i-1]+1 if i else 0
    b=pos[j] if j<len(pos) else pos[-1]+1
    if SOFT.sub('',text[a:b])!=clean(text)[i:j]:
        return
    return text[:a]+word+text[b:]


def unanimous(track,text,views,regions):
    x=clean(text)
    y=clean(views[0])
    if not all(clean(s)==y and VALID.fullmatch(s) and not LITERAL.search(s) for s in views):
        return
    i,j,word=span(x,y)
    k=len(y)-len(x)
    if (not 2<=k<=15 or not 0<=j-i<=2 or not HAN.fullmatch(word+x[i:j])
            or i+len(x)-j<4 or not word.strip('嗯啊呃了的哦那嘛吧呢')):
        return
    out=splice(text,i,j,word)
    if not out:
        return
    evidence=locality(track,text,out,regions,strict=False)
    if not evidence:
        return
    if evidence['ctcGain']<2.75*k or j>i and evidence['ctcGain']<max(12.,4*k):
        return
    trace=dict(**evidence,added=k,agreement=3,multi=1,prefix=int(i==0),tail=int(j==len(x)))
    # A fixed number can be a quantity, a year or part of a product identifier.
    # Never let agreement alone modify it. Expose only a local listen-back marker.
    if risk(x,y,i,j,word):
        return text,dict(trace,manual=1,criticalAudio=1)
    return out,dict(trace,accepted=1)


def finish(text,out,info):
    x,y=clean(text),clean(out)
    i,j,word=span(x,y)
    # Do not reintroduce nonlexical hesitations at an interrupted seam.
    condensed=word.strip('嗯呃')
    if len(condensed)>j-i and condensed!=word:
        revised=splice(text,i,j,condensed)
        if revised:
            k=len(condensed)-j+i
            return revised,dict(info,added=k,multi=int(k>=2))
    return out,info


def infer(track,text,raw,packet,regions):
    """No timestamps, loss flag or gap width. Never use the pristine draft wholesale."""
    if not regions or not 2<=len(text)<=160 or not VALID.fullmatch(text) or LITERAL.search(text):
        return text,{}
    if (not isinstance(packet,dict) or packet.get('id')!=signature(raw)
            or type(packet.get('heard')) not in (tuple,list) or len(packet['heard'])!=3
            or not all(type(s)==str for s in packet['heard']) or activity(raw)<10):
        return text,dict(staleAudio=1)
    x=clean(text)
    primary=clean(packet['heard'][0])
    if (primary==x or not 1<=len(primary)-len(x)<=20 or
            SequenceMatcher(None,x,primary,autojunk=False).ratio()<.37):
        return text,{}
    changes={}
    for flag in ('internal','tail'):
        y,info=patch(text,raw,packet,flag)
        if y==text:
            continue
        local=locality(track,text,y,regions)
        if not local:
            continue
        k=info['added']
        if k<2 and (info['agreement']<3 or local['ctcGain']<5):
            continue
        if local['interruptedCharacters'] and (info['agreement']<3 and local['ctcGain']<3.1*k):
            continue
        changes[y]={**info,**local}
    if len(changes)==1:
        return finish(text,*next(iter(changes.items())))
    if not changes and 2<=len(x)<=112 and activity(raw)>=2*len(primary):
        candidate=unanimous(track,text,packet['heard'],regions)
        if candidate:
            return finish(text,*candidate)
    return text,{}
