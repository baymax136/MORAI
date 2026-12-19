"""Masked, sound-constrained second opinions for unchanged text."""
import re
import numpy as np
from context12 import MODAL, safe_change, CONTRAST
from engine import NOT, REPEAT
from phonetic13 import HAN, fixed, forbidden, clean
from semantic15 import PROTECTED, LITERAL, reliable
from audio17 import PERSONAL, TITLE, CONDITION, RISK
from span_text import CLAIM

KEEP=re.compile('拼写|本名|一字|同音|原字|取名|姓名|尊称|原话|读音|拼音|账号|订单号|联系人|人名|亲属|'
                '专有|别名|全名|原先叫|简称|保留|亲自|说错|口误|纠正|更正|地址|金额|药品|药量|剂量|'
                '选择题|原意|原封|台词|曾用名|署名|昵称|字样|账号|原名|文件名|音译|标注|绰号|密码|叫做|姓')
SIGNAL=re.compile('先生|小[一-鿿]$|叫|名字是|女士|给|转给|联系|找|交给|送给|同事|老师|让|请|老')


def fine(x,y):
    return (safe_change(x,y) and not forbidden(y) and not LITERAL.search(y)
            and all(r.findall(x)==r.findall(y) for r in (NOT,MODAL,PERSONAL,TITLE,CONDITION,RISK,KEEP)))


def alternatives(model,x,scores):
    if (len(x)!=len(scores) or not 7<=len(x)<=86 or not re.fullmatch(r'[一-鿿，。？！、；：,.!？? ]+',x)
            or KEEP.search(x) or REPEAT.search(x) or forbidden(x) or LITERAL.search(x)
            or PERSONAL.search(x) or TITLE.search(x) or CONTRAST.search(x)):
        return []
    seq=model.encode(x)
    pool={}
    for i,row in enumerate(scores):
        c=x[i]
        old=seq[i+1]
        if old<5 or not HAN.fullmatch(c) or c in PROTECTED or fixed(c):
            continue
        if row[old]-np.partition(row,-2)[-2]>6:
            continue
        if (SIGNAL.search(x[max(0,i-2):i]) or x[i+1:i+3] in ('老师','女士','先生','同学')):
            continue
        before=model.index.support(x,i,i+1)
        for j in np.argpartition(row,-20)[-20:]:
            word=model.inv[j]
            margin=float(row[j]-row[old])
            if (j==old or not HAN.fullmatch(word) or len(word)!=1 or margin< -5.8
                    or model.index.distance(c,word)!=0 or not reliable(c,word,x,i,i+1,model.index,())):
                continue
            y=x[:i]+word+x[i+1:]
            after=model.index.support(y,i,i+1)
            if (before>after+1 or not fine(x,y) or (before and not after)
                    or (margin< -2.1 and before)):
                continue
            pool[y]=(margin+.16*(after-before),i,i+1,before,after)
        if i+1>=len(x) or not HAN.fullmatch(x[i:i+2]):
            continue
        src=x[i:i+2]
        for word in model.index.matches.get(model.index.read(src),())[:10]:
            if (not all(s!=t and t in model.vocab for s,t in zip(src,word)) or
                    not reliable(src,word,x,i,i+2,model.index,()) or model.index.distance(src,word)!=0):
                continue
            delta=[float(scores[i+k,model.vocab[t]]-scores[i+k,seq[i+k+1]]) for k,t in enumerate(word)]
            y=x[:i]+word+x[i+2:]
            if min(delta)>1 and sum(delta)>6 and not model.index.words.get(src) and fine(x,y):
                pool[y]=(sum(delta),i,i+2,0,model.index.words[word])
    return sorted([(v,y) for y,v in pool.items()],reverse=True)[:3]


def check(model,x,scores):
    choices=alternatives(model,x,scores)
    if not choices:
        return x
    seq=model.encode(x)
    rows=[]
    for (_,i,j,_,_),y in choices:
        rows.append(seq[:i+1]+[4]*(j-i)+seq[j+1:])
        rows.append(model.encode(y))
    results=model.predict(rows)
    found=[]
    for t,((priority,i,j,before,after),y) in enumerate(choices):
        hole,restored=results[2*t:2*t+2]
        new=rows[2*t+1]
        contrasts=[hole[z,new[z+1]]-hole[z,seq[z+1]] for z in range(i,j)]
        stable=[restored[z,new[z+1]]-restored[z,seq[z+1]] for z in range(i,j)]
        if min(stable)<8:
            continue
        if j-i==1:
            n=new[i+1]
            if (hole[i].argmax()!=n or contrasts[0]<(8 if before else 8.6)
                    or hole[i,n]-np.partition(hole[i],-2)[-2]<1.6):
                continue
            if not after and (float(hole[i,n]-hole[i].max())<0 or min(stable)<18):
                continue
            threshold=.94 if after else .982
        else:
            if min(contrasts)<7.5 or min(stable)<14 or after<6:
                continue
            threshold=.87
        if model.evidence(x,y)>threshold:
            found.append(y)
    return found[0] if len(found)==1 else x

