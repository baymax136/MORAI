from math import isfinite
from select14 import risk
from semantic15 import LITERAL
from phonetic13 import forbidden,fixed,clean
def plan(index,parts,limit=3,audio_ms=14500,locate=None):
    if (type(parts) not in (list,tuple) or not 1<=len(parts)<=160 or type(limit)!=int or limit<=0 or
        type(audio_ms) not in (int,float) or not isfinite(audio_ms) or audio_ms<=0):return []
    scored=[]
    scanned=0
    last=0
    for i,r in enumerate(parts):
        if not isinstance(r,dict) or not isinstance(r.get('text'),str):return []
        start,end=r.get('start'),r.get('end')
        if (any(type(v) not in (int,float) or not isfinite(v) for v in [start,end]) or
                start<0 or end<=max(start,last) or start<last-320):return []
        last=end
        seconds=(end-start)/1000
        if not .45<=seconds<=14.5:continue
        priority,reason=risk(index,r['text'])
        text=r['text']
        if (r.get('truncated') is True and 6<=len(clean(text))<=86 and not LITERAL.search(text)
            and not forbidden(text) and not fixed(text)):priority,reason=15,'incomplete'
        if locate and scanned<12 and priority<12:
            scanned+=1
            score=locate(r['text'])
            if score>=2.7 and score+6>priority:priority,reason=min(13,score+6),'omission'
        if priority>=5:scored.append((priority/(1+seconds*.052),i,end-start,reason))
    result=[]
    remain=min(audio_ms,24000)
    for score,i,length,reason in sorted(scored,key=lambda r:(-r[0],r[1])):
        if remain>=length:
            result.append(dict(i=i,ms=round(length),reason=reason))
            remain-=length
            if len(result)>=min(3,limit):break
    return result
