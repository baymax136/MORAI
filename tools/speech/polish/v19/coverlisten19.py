"""Listen-back for acoustically compressed or fused words in a native draft.

The return type contains a time span only. Neither local hypotheses nor
frame predictions are allowed to appear as an edit or a suggested word.
"""
from collections import Counter
from dataclasses import dataclass
import re

import numpy as np
from clockwave19 import milliseconds

SOFT=frozenset('e en n er eng o oh a ai ah ei ou ya yu wa ye ha wo me ne le ba ma na li de ga EN'.split())
FILL=frozenset('啊呀嘛了呢的地着得吗呃噢诶呐哎哦唉嗯儿欸吧哪哈哼啦哇咦额喔哟')
READS=((1270,1300,1.),(850,1030,.955),(400,740,.92),(260,620,1.025),
       (660,1300,1.),(1130,1530,.943),(1630,2150,.91),(570,820,.951))


def ids(alpha,text):
    return {i for c in text for i in alpha.mapping.get(c,())}


def anchor(late,early,ch,start,end,aim):
    """Pair independent peaks within one encoder frame, with a weak time prior."""
    keys=late.alphabet.mapping.get(ch)
    lo=max(0,int(np.ceil(start)))
    hi=min(len(late.logp),int(np.floor(end))+1)
    if not keys or lo>=hi:return
    a=late.logp[lo:hi,list(keys)].max(1)
    b=early.logp[lo:hi,list(keys)].max(1)
    found=[]
    for i,u in enumerate(a):
        if u< -4.35:continue
        for j in range(max(0,i-1),min(len(b),i+2)):
            v=b[j]
            if v< -3.3 or max(u,v)<-1.85:continue
            score=min(u,v)+max(u,v)*.35-.35*abs(i-j)-.21*abs(lo+(i+j)*.5-aim)
            found.append((score,lo+i,lo+j))
    return max(found,default=None)


@dataclass(frozen=True)
class Window:
    first:int
    stop:int
    start:int
    end:int
    common:int
    distinct:int
    lexical:int
    stable:int
    spread:int


def evidence(late,early,glyph,symbols,x,p,l,r,skip):
    if not (0<p and p+skip<len(x)):return
    a=anchor(late,early,x[p-1],l-5,min(l+3,r+1),l)
    b=anchor(late,early,x[p+skip],max(r-2,l+1),r+9,r+2+skip)
    if a is None or b is None:return
    start=max(a[1:]);end=min(b[1:])
    if not 3<=end-start<=20 or end-r<2+skip*.5:return
    if float(late.simultaneous[start:end+1,0].max())>.145:return
    alpha=late.alphabet
    near=ids(alpha,x[max(0,p-2):p]+x[p+skip:p+skip+2])
    old=ids(alpha,x[p:p+skip])
    channels=(set(),set())
    han=set()
    times=[]
    stable=0
    distinct=0
    for t in range(start+1,end):
        phones=[]
        for k,v in enumerate((late.logp[t],early.logp[t])):
            j=int(v[1:].argmax())+1
            if j in near or v[j]<=-3.4:continue
            channels[k].add(j)
            phones.append(j)
        if not phones:continue
        stable+=int(len(phones)==2)
        times.append(t)
        if any(j not in old for j in phones):distinct+=1
        j=int(glyph[t,1:].argmax())+1
        ch=symbols[j]
        if j>1 and glyph[t,j]>-3.7 and ch not in FILL and ch not in x[max(0,p-2):p+skip+2]:
            han.add(ch)
    both=channels[0]&channels[1]
    union=channels[0]|channels[1]
    core=sum(alpha.names[j] not in SOFT for j in union-old)
    if stable<2 or not han or len(union)<2 or not core:return
    if skip and (distinct<3 or core<2):return
    return Window(times[0],times[-1],start,end,len(both),min(map(len,channels)),
                  len(han),stable,times[-1]-times[0])


def views(pcm,left,right):
    from relisten19 import mute
    from tempo19 import balance
    from listen19 import waveform
    # The start estimate for the next token may sit at the start of a
    # suppressed word. Include the following 366 ms in each control.
    a,b=milliseconds(left),milliseconds(right)
    lo=max(a-20,b-215)
    hi=min(len(pcm)//32,b+366)
    if hi-lo<120:return []
    clips=[]
    for j,(pre,post,rate)in enumerate(READS):
        start=max(0,lo-pre)
        end=min(len(pcm)//32,hi+post)
        shift=(-45,24,50,0)[j%4]
        control=mute(pcm,max(0,lo+shift),min(len(pcm)//32,hi+shift))
        for origin in (pcm,control):
            y=np.frombuffer(origin,dtype='<i2')[start*16:end*16]
            if j%2:y=balance(y)
            wave=waveform(y,rate,16*(176+j%4*36))
            if not wave:return []
            clips.append(wave+bytes(32*196))
    return clips


def unspoken(x,p,base,control):
    """The same insert between unchanged neighbors must disappear under erasure."""
    from audio18 import clean
    def votes(rows):
        result=Counter()
        for text,ok in rows:
            if not ok or '�' in text:continue
            heard=clean(text)
            candidates=set()
            for a,b in ((2,2),(1,2),(2,1)):
                if a>p or b+p>len(x):continue
                words=re.findall(x[p-a:p]+'([一-鿿]{1,4}?)'+x[p:p+b],heard)
                if len(words)==1:candidates.add(words[0])
            for w in candidates:
                if not set(w)-FILL or w in x[p-1:p+1]:continue
                if w[0]==x[p-1]or w[-1]==x[p]:continue
                result[w]+=1
        return result
    full=votes(base)
    erased=votes(control)
    return max((n for w,n in full.items()if not erased[w]),default=0)


def assess(x,p,scores,l,r,window,skip):
    m=scores[p]
    if skip:
        other=scores[p+1]
        # A single fused word can shift two consecutive boundaries.
        if (m[6]+other[6]>=1.27 and max(m[5],other[5])>.46 and
                window.spread>=3 and window.lexical>=2 and window.common>=1 and
                not re.search(r'(.{1,3})\1',x[max(0,p-2):p+4])):
            return 'fused'
        return
    if (m[1]>=.955 and m[5]>.87 and window.distinct>=3 and
            window.common>=2 and window.lexical>=2 and window.spread>=3):
        return 'acoustic'
    if window.common and window.distinct>=2 and window.spread>=1:return 'masked'


def candidates(scene,primary,secondary):
    mean=(primary+secondary)*.5
    for p in range(1,len(scene.x)):
        l,r=map(float,(scene.before[p],scene.after[p]))
        if not (l>=1 and 1<=r-l<=14 and scene.slots[p].concurrent<.145):continue
        a=mean[p]
        if a[1]>=.69 and a[2]>=.65 and a[7]>=.65 and a[5]>=.43:
            yield p,l,r,0
        if (p+2<len(scene.x) and min(a[1],mean[p+1,1])>=.44 and min(a[6],mean[p+1,6])>=.40):
            yield p,l,r,2


def check(editor,tap,scene,primary,secondary,track,pcm):
    if not hasattr(editor,'coverage'):return
    choices=list(candidates(scene,primary,secondary))
    if not 1<=len(choices)<=5:return
    from sonicpack19 import get
    from coverhead19 import measure
    reader=get(tap,editor)
    early,glyph=reader.read([pcm])[0]
    neural=measure(editor.coverage,track,scene,reader,early,glyph)
    scores=(neural+(primary+secondary)*.5)*.5
    results=[]
    for p,l,r,skip in choices:
        m=scores[p]
        if skip:
            if not (m[1]>.60 and m[6]>.50 and scores[p+1,1]>.52 and scores[p+1,6]>.55):continue
        elif not (m[1]>=.83 and m[2]>=.84 and m[7]>=.86 and m[5]>=.72 and neural[p,1]>=.69):
            continue
        win=evidence(track,early,glyph,reader.symbols,scene.x,p,l,r,skip)
        if not win:continue
        kind=assess(scene.x,p,scores,l,r,win,skip)
        if kind:results.append((p,l,r,win,kind))
    if len(results)!=1:return
    p,l,r,win,kind=results[0]
    if kind=='masked':
        from microasr19 import read
        waves=views(pcm,l,r)
        if not waves:return
        readings=[(t.text,t.finished)for t in read(tap.scorer,tap.extract.batch(waves),limit=22)]
        if unspoken(scene.x,p,readings[::2],readings[1::2])<4:return
    lo=milliseconds(win.first)
    hi=milliseconds(win.stop)
    if not (0<=lo<hi<len(pcm)//32):return
    return [max(0,lo-650),min(len(pcm)//32,hi+750)],kind

