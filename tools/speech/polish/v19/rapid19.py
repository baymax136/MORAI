"""Listen-back markers for contested compressed speech.

A single fast word with an unstable phone is not a detection. Require the
two intact redecodes to disagree about the same bounded span, and locally
slowed audio to corroborate material absent from the original draft.
"""
from collections import Counter
from difflib import SequenceMatcher
from audio18 import clean,HAN,NOISE
from listen19 import moment
from qualifier19 import RISK,local_views


def zones(track,text,ms):
    if not ms or not 7<=len(text)<=126 or RISK.search(text):
        return
    x=clean(text)
    if not HAN.fullmatch(x):
        return
    units,_,path=track.hypotheses(text)
    if len(x)!=len(units) or len(path)<.6*len(units):
        return
    events=track.events
    for z,((i,u),(j,v)) in enumerate(zip(path,path[1:])):
        if i<=0 or j+2>len(units) or j-i<2 or j-i>6 or v-u>7:
            continue
        l=next(((k,m) for k,m in reversed(path[:z+1]) if i-3<=k<=i-1),None)
        r=next(((k,m) for k,m in path[z+1:] if j+1<=k<=j+3),None)
        if not l or not r:
            continue
        p,a=l
        q,b=r
        begin,end=moment(events[a])//16,moment(events[b])//16
        if end<=begin or end>ms or end-begin>1330:
            continue
        weak=sum(e.probability<.70 for e in events[a+1:b])
        # A burst, or a more serious collapse on a moderately fast phrase.
        if (weak>=2 and (q-p)*1000>=(end-begin)*6.8 and len(units)*1000>=ms*5.4 or
                weak>=4 and (q-p)*1000>=(end-begin)*5.4):
            yield p+1,q,begin,end


def proposals(x,y):
    ops=[(i,j,l,r) for tag,i,j,l,r in SequenceMatcher(None,x,y,autojunk=False).get_opcodes()
         if tag!='equal' and HAN.fullmatch(y[l:r])]
    for k,(i,_,a,_) in enumerate(ops):
        for _,j,_,b in ops[k:]:
            if j-i>6 or b-a>9:
                break
            if i<2 or a<2 or min(len(x)-j,len(y)-b)<2 or b-a<2 or j==i:
                continue
            if x[i-2:i]==y[a-2:a] and x[j:j+2]==y[b:b+2]:
                yield i,j,y[a:b]


def verify(recognizer,wave,text,regions,heard,trace):
    x=clean(text)
    if len(heard)!=2 or any(not y or len(y)>176 or NOISE.search(y) for y in heard):
        return
    a,b=[{(i,j):part for i,j,part in proposals(x,clean(s))} for s in heard]
    for (i,j),s in a.items():
        other=b.get((i,j))
        if not other or other==s or max(len(s),len(other))<=j-i:
            continue
        window=next(((lo,hi) for l,r,lo,hi in regions if l<=i<j<=r),None)
        if not window:
            continue
        lo,hi=window
        left,right=x[i-2:i],x[j:j+2]
        if x.count(left)!=1 or x.count(right)!=1:
            continue
        bank=Counter()
        for sample in local_views(wave,lo,hi):
            y=recognizer.decode(sample)
            trace['rushViews']=trace.get('rushViews',0)+1
            if NOISE.search(y) or len(y)>176:
                continue
            s0=clean(y)
            if s0.count(left)==s0.count(right)==1:
                part,found,_=s0.partition(left)[2].partition(right)
                if found and len(x[i:j])<len(part)<=9 and HAN.fullmatch(part):
                    bank[part]+=1
        for part,votes in bank.most_common():
            links=any(part.startswith(l[:2]) and part.endswith(r[-2:]) and len(part)>=4
                      for l,r in ((s,other),(other,s)))
            if votes>=4 and part in (s,other) or votes>=2 and links:
                return dict(manual=1,detected=1,possibleMulti=1,rush=1,localVotes=votes,
                            reviewMs=[max(0,lo-190),min(len(wave)//32,hi+220)])
        return
