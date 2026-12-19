"""Risk ranking before any second audio pass. No dependency on a target transcript."""
from math import isfinite
from phonetic13 import HAN,PARTICLES,POLY,fixed,forbidden,clean
from senses14 import candidates,LITERALS,CANDIDATE,cues,PAIRS
from context12 import EMPHASIS,NUMBER,STRONG,RISK_WORDS
import re

DOUBLE=re.compile(r'([一-鿿]{2,6})\1')
DELIBERATE=re.compile('试试|研究|考虑|商量|讨论|交流|锻炼|放松|看看|了解|谢谢|想想|学习|认识|帮忙|仔细|检查|打听|联系|走走|练习|体会|休息|体验|打扫|明白|慢慢|好好|开心|漂亮|高兴|再说|请求|加油|能不能|是不是|想不想|确实|十分|多次|反复|重读|强调')
def contraction(text):
    """Propose at most one internal accidental doubling. Never rewrite without audio."""
    if (len(text)>160 or EMPHASIS.search(text) or re.search(r'[A-Za-z0-9]',text) or LITERALS.search(text) or
        STRONG.search(text) or RISK_WORDS.search(text) or DELIBERATE.search(text) or forbidden(text)):return
    matches=list(DOUBLE.finditer(text))
    if len(matches)!=1:return
    m=matches[0]
    a,b=m.span()
    if (NUMBER.search(text[max(0,a-1):b+1]) or len(clean(text[:a]))<2 or len(clean(text[b:]))<2 or text.count(m[1])!=2 or
        len(set(m[1]))<2 or not HAN.fullmatch(text[a-1:b+1])):return
    if len(m[1])==2 and not text[b:].startswith(('的','了','过','着','到','进','出','给','在','后','之前','时')):return
    return text[:a]+text[a+len(m[1]):]

def risk(index,text):
    if (len(text)>256 or len(clean(text))<5 or forbidden(text) or LITERALS.search(text) or
        re.search(r'身份证|银行卡|发票号|证件号|工号|验证码|密码|https?://',text)):return 0,''
    # Clear domain cues are resolved in text. Spend time only on weak or competing ones.
    if contraction(text):return 14,'duplicate'
    best=(0,'')
    for m in CANDIDATE.finditer(text):
        i,j=m.span(1)
        for y,src,dst in PAIRS[m[1]]:
            if not any(cues(text[:i],text[j:],dst,src)):
                best=max(best,(5,'sense'))
    for run in HAN.finditer(text):
        s=run[0]
        if len(s)<3:continue
        for i in range(len(s)-1):
            for n in (2,3,4):
                x=s[i:i+n]
                if len(x)!=n or x in index.words or fixed(x) or any(c in PARTICLES for c in x):continue
                for y in index.matches.get(index.read(x),())[:3]:
                    if index.words[y]<6 or fixed(y):continue
                    delta=[q for q in range(n) if x[q]!=y[q]]
                    if len(delta)!=1:continue
                    k=delta[0]
                    if y[k] in PARTICLES or x[k] in POLY or y[k] in POLY:continue
                    old=index.support(s,i+k,i+k+1)
                    new=index.words[y]+4*(n-2)
                    if old+4>new or index.words.get(x[k],0)>16:continue
                    # A different strong word spanning the boundary usually means false segmentation.
                    if old==0 and index.support(s,i+n-1-k,i+n-k)>new+2:continue
                    best=max(best,(min(13,new-old),'lexical'))
    return best

def plan(index,parts,limit=3,audio_ms=14500):
    if (type(parts) not in (list,tuple) or not 1<=len(parts)<=160 or type(limit)!=int or limit<=0 or
        type(audio_ms) not in (int,float) or not isfinite(audio_ms) or audio_ms<=0):return []
    scored=[]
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
        if priority>=5:scored.append((priority/(1+seconds*.052),i,end-start,reason))
    result=[]
    remain=min(audio_ms,24000)
    for score,i,length,reason in sorted(scored,key=lambda r:(-r[0],r[1])):
        if remain>=length:
            result.append(dict(i=i,ms=round(length),reason=reason))
            remain-=length
            if len(result)>=min(3,limit):break
    return result
