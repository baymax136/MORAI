"""Acoustic tests of a clock-aligned insertion. Never use text as a prompt."""
import re
import numpy as np
from audio18 import clean
from listen19 import waveform
from timechoice19 import insert


def milliseconds(frame):
    i=int(round(frame))
    return (i//13)*1000+(i%13)*80


def focus(begin,end,n):
    if not 0<=begin<=end<=320 or n<500:return
    lo=max(0,milliseconds(begin)-76)
    hi=min(n,milliseconds(end)+84)
    if not 110<=hi-lo<=810:return
    return lo,hi


def clocks(pcm,begin,end):
    from relisten19 import mute
    interval=focus(begin,end,len(pcm)//32)
    if not interval:return
    lo,hi=interval
    width=hi-lo
    margin=round(max(165,width*.98))
    if lo-margin<0 or hi+margin>len(pcm)//32:return
    shift=min(54,round(width*.22))
    # Both displaced controls cover the same duration as the target.
    # Shift the center mask to avoid depending on one exact time boundary.
    return [(lo+o,hi+o,mute(pcm,lo+o,hi+o))
            for o in (-margin,margin,-shift,0,shift)]


def token_ranges(codec,text,p,n):
    end=p+n
    index=[]
    pos=0
    for j,k in enumerate(codec.encode(text)):
        token=codec.piece(k)
        length=sum('一'<=c<='鿿'for c in token)
        if length and pos<end and pos+length>p:index.append(j)
        pos+=length
    return index


def compare(net,tower,pcm,text,p,z,begin,end):
    from phase19 import audio_views
    masks=clocks(pcm,begin,end)
    if not masks:return
    if min(begin,end)<1 or len(text)>155:return
    changed=insert(text,p,z)
    ids=token_ranges(net.tokenizer,changed,p,len(z))
    if not ids:return
    plans=((1.,2080,False),(.964,5120,False),(1.033,2752,False),(.934,2208,False))
    shifted=list(audio_views(pcm,plans))
    if len(shifted)!=len(plans):return
    clips=[pcm,*shifted,*[v for _,_,v in masks]]
    # Compare the same position in the candidate and the intact draft.
    # Dialog context is identical for all ten audio conditions.
    features=tower.batch(clips)
    out=[]
    for i in range(0,len(features),5):
        group=features[i:i+5]
        result=net.evaluate([a for a in group for _ in range(2)],[text,changed]*len(group),detail=True)
        for left,right in zip(result[::2],result[1::2]):
            v=right[1]
            score=sum(v[k][2]for k in ids)
            out.append((round(right[0]-left[0],3),round(score,3),v[ids[0]][1],v[ids[-1]+1][2]))
    return out


def isolated(pcm,begin,end):
    t=milliseconds(begin)
    extra=max(0,milliseconds(end)-t-80)
    source=np.frombuffer(pcm,'<i2')
    windows=[(1200,1550,1.),(1050,1280,.959),(870,920,1.),(770,1160,1.02),
             (600,750,1.),(450,810,.92),(330,725,.97),(230,710,.94),
             (200,570,1.),(1450,1050,.963),(1670,1350,1.),(1320,1720,.937)]
    seen=set()
    for i,(left,right,speed) in enumerate(windows):
        a=max(0,t-left)
        b=min(len(source)//16,t+right+extra)
        key=(a,b,speed)
        if key in seen or b-a<480:continue
        seen.add(key)
        audio=waveform(source[a*16:b*16],speed,(150+40*(i%3))*16)
        if audio:
            yield a,b,speed,audio+bytes(32*240)


def surrounding(x,p,z,heard):
    s=clean(heard)
    best=(0,0,0,0)
    for m in re.finditer(re.escape(z),s):
        a=m.start()
        b=m.end()
        k=0
        while k<p and k<a and x[p-1-k]==s[a-1-k]:k+=1
        n=0
        while b+n<len(s) and p+n<len(x) and s[b+n]==x[p+n]:n+=1
        best=max(best,(min(k,n),k+n,k,n))
    return best


def listen(net,tower,pcm,begin,end,limit=21):
    from microasr19 import read
    pool=list(isolated(pcm,begin,end))
    if len(pool)<5:return []
    turns=read(net,tower.batch([v[-1]for v in pool]),limit=limit)
    return [(a,b,rate,t) for (a,b,rate,_),t in zip(pool,turns,strict=True)]


def paths(text,p,decoded):
    """Exact insertion alternatives between two unchanged anchors."""
    x=text
    tallies={}
    n=len(x)
    if not 0<p<n:return {}
    for _,_,_,turn in decoded:
        if not turn.finished or '�' in turn.text:continue
        y=clean(turn.text)
        if not re.fullmatch('[一-鿿]{3,44}',y):continue
        paths={}
        for a in range(1,len(y)):
            if x[p-1]!=y[a-1]:continue
            for b in range(a,min(len(y),a+8)):
                if x[p]!=y[b]:continue
                w=y[a:b]
                left=right=1
                while left<a and left<p and x[p-left-1]==y[a-left-1]:left+=1
                while b+right<len(y) and p+right<n and x[p+right]==y[b+right]:right+=1
                pair=min(left,right)
                quality=left+right+pair
                if quality<4:continue
                value=quality,pair,left+right
                if w not in paths or value>paths[w]:
                    paths[w]=value
        # Do not count the same audio more than once. Disallow a tie between
        # different insertions even if one happens to be present in another.
        if not paths:continue
        order=sorted(paths.items(),key=lambda q:q[1],reverse=True)
        if len(order)>1 and order[0][1]==order[1][1]:continue
        word,(_,pair,size)=order[0]
        t=tallies.setdefault(word,[0,0,0,0])
        t[0]+=1
        t[1]+=int(pair>1)
        t[2]+=int(size>=5)
        t[3]=max(t[3],size)
    return tallies


