"""Delivery policy on the fixed text17 graph. Keep the first blind run reproducible."""
from pathlib import Path
import re
import sys

import numpy as np
from text17 import Editor as Candidate, Recovery
from span_text import allowed, eligible, bridges, verify, CLAIM, SPECIFIC, DANGEROUS
from sound_text import KEEP
from phonetic13 import clean, forbidden, HAN, fixed, PARTICLES
from engine import NOT, STRONG, REPEAT
from context12 import NUMBER, MODAL, RISK_WORDS, safe_change
from semantic15 import LITERAL
from recovery16 import probabilities
from recovery17 import changed_region
from audio17 import CONDITION, PERSONAL, TITLE, SKIP
from explicit_release import revise

DIFFERENT=re.compile('并非|简写|缩写|简称|简称为|两个|另外|分别|各自|另一|不同|区别|不一样|省略|不要|'
                     '前者|后者|叫做|原文|原话|引用|对比|相比|比较|不用|只用|照抄|逐字|保留|改成|改为|'
                     '公司名|姓名|昵称|不对|更正|口误|说错|别称|特意|有意|故意|以下|以下简称|换成')
GRAMMAR=set('他她它您我你谁其的地得到有无没不正只不是而再还又要在上及也或应者会能可该将已去从给比为将啦着了呢所过')
SPEECH=re.compile('验证码|账户|收件人|签名|账号|别名|收款|笔名|药量|剂量|药品|付款|汇款|转账|交易|银行|发票号|'
                  '按原|发音|读作|同音词|同名|首字|逐字保留|字面|原字|昵称|署名|改名|品牌|保留原|公司叫|'
                  '版号|身份号码|身份证|手机号码|去掉|写成|原来是|故意|原封|不要改|化名|原样|重复|绝对不能')
NAME=re.compile(r'(?:给|姓|联系|请|找|同事|名字|通知|老|小|叫|收件|名为|名叫|让|转告|这是|是我)[一-鿿]?$')
OPEN=re.compile(r'[一-鿿，、。？！；：,?! ]{7,86}')
RESTRICT=re.compile('删除|新增|关闭|打开|修改|执行|提交|收款|退款|提取|密码|命令|批准|需要|手机号|前往|同意|允许|支付|取消|发给')
PROTECT=(NOT,STRONG,CONDITION,MODAL,NUMBER,RISK_WORDS,RESTRICT,TITLE,PERSONAL)


class Cache(Recovery):
    # Retain at most one set of unmasked activations during a request.
    def predict(self,rows):
        first=super().predict(rows)
        if (len(rows)==1 and getattr(self.local,'capture',False) and self.local.saved is None
                and 4 not in rows[0] and len(rows[0])<=88):
            self.local.saved=(rows[0],first[0])
        return first


def stable(x,y):
    return all(rx.findall(x)==rx.findall(y) for rx in PROTECT)


def spelling(model,x,logits):
    """A competing same-sound token must also win with the slot hidden."""
    ids=model.encode(x)
    top=logits.argmax(-1)
    proposals=[]
    for i,(c,idx) in enumerate(zip(x,ids[1:-1])):
        if (idx==top[i] or idx<5 or c in GRAMMAR or not HAN.fullmatch(c) or fixed(c)
                or NAME.search(x[max(0,i-5):i]) or x[i+1:i+3] in ('老师','先生','同学','女士','经理')):
            continue
        src=logits[i]
        high=float(src[top[i]])
        for k in src.argsort()[-1:-33:-1]:
            target=model.inv[k]
            diff=float(src[k]-src[idx])
            if diff<3.9 or high-src[k]>12:
                break
            if (not HAN.fullmatch(target) or target in GRAMMAR or len(target)!=1 or fixed(target)
                    or model.index.distance(c,target)!=0):
                continue
            y=x[:i]+target+x[i+1:]
            if not stable(x,y) or not safe_change(x,y):
                continue
            old=model.index.support(x,i,i+1)
            new=model.index.support(y,i,i+1)
            if (old and diff<11 or old>new and target not in x or
                    (not new and diff<10) or
                    any(x[a:b] in model.index.words and y[a:b] not in model.index.words
                        for a in range(max(0,i-3),i+1) for b in range(max(i+1,a+3),min(len(x),a+5)+1))):
                continue
            proposals.append((diff,i,int(k),y,old,new))
            break
    if not 1<=len(proposals)<=3:
        return x
    tests=[]
    for _,i,idx,y,_,_ in proposals:
        row=ids.copy()
        row[i+1]=4
        tests.extend([row,model.encode(y)])
    logit=model.predict(tests)
    result=list(x)
    for t,(diff,i,idx,y,old,new) in enumerate(proposals):
        blind,restored=logit[2*t:2*t+2,i]
        gap=float(blind[idx]-blind[ids[i+1]])
        advantage=float(blind.max()-blind[idx])
        if (gap<7 or restored[idx]-restored[ids[i+1]]<10 or
                (old and (gap<14 or advantage>1)) or (not new and (diff<11 or gap<11)) or
                (advantage>6 and (diff<10 or advantage>10))):
            continue
        if model.evidence(x,y)<(.945 if old else .835):
            continue
        result[i]=y[i]
    out=''.join(result)
    return out if stable(x,out) else x


def echo(model,x):
    """Use an earlier verbatim occurrence with enough matching characters at each end."""
    if (not 13<=len(x)<=86 or DIFFERENT.search(x) or CLAIM.search(x) or forbidden(x) or
            LITERAL.search(x) or SPEECH.search(x) or DANGEROUS.search(x)):
        return
    pool={}
    for i in range(6,len(x)-1):
        if not HAN.fullmatch(x[i-1:i+1]) or not model.clear_boundary(x,i):
            continue
        # Compare the unchanged left and right context by expanding around
        # two occurrences. At least one side must be a lexical bigram.
        for j in range(1,i-2):
            if x[j-1]!=x[i-1]:
                continue
            a=1
            while a<min(5,j) and x[j-a-1]==x[i-a-1] and HAN.fullmatch(x[j-a-1]):
                a+=1
            for n in range(2,9):
                end=j+n
                if end>=i-a or x[end]!=x[i]:
                    continue
                b=1
                while b<min(5,len(x)-i,i-a-end) and x[end+b]==x[i+b] and HAN.fullmatch(x[i+b]):
                    b+=1
                w=x[j:end]
                if (a+b<3 or set(x[i-a:i])<=PARTICLES or set(x[i:i+b])<=PARTICLES or
                        end+b>i-a or not HAN.fullmatch(w) or fixed(w) or
                        any(t in w for t in ('我的','他的','她的','如果','以及','然后','要去','刚才','我们','自己')) or
                        x[i-1:i+1] in model.index.words or w[0]==x[i-1] or w[-1]==x[i]):
                    continue
                y=x[:i]+w+x[i:]
                if not stable(x,y) or DIFFERENT.search(y) or not safe_change(x,y):
                    continue
                merit=(a+b,min(a,b))
                if y not in pool or pool[y][0]<merit:
                    pool[y]=merit,i
    if not pool:
        return
    order=sorted(pool,key=lambda y:pool[y][0],reverse=True)
    if len(order)>1 and pool[order[0]][0][0]<=pool[order[1]][0][0]:
        return
    y=order[0]
    (size,edge),i=pool[y]
    model.load()
    _,states=model.hidden([model.encode(x)])
    loc,_=model.boundaries([t[0] for t in states])
    if (size<4 and loc[i]<3 or edge==1 and loc[i]<.45 or size==4 and loc[i]<-1.5):
        return
    if model.evidence(x,y)>(.965 if size<=3 else .87):
        return y


def strong_gap(m,x):
    """Independently compare raw/rebuilt predictions after a spelling veto."""
    ids=m.encode(x)
    _,states=m.hidden([ids])
    loc,_=m.boundaries([s[0] for s in states])
    positions=sorted([(float(loc[i]),i) for i in range(2,len(x)-1) if HAN.fullmatch(x[i-1:i+1])
                      and m.clear_boundary(x,i) and loc[i]>2.75],reverse=True)[:2]
    if not positions:
        return
    spans=[(i,n) for _,i in positions for n in (2,3,4,5)]
    raw,corrected=m.fill(x,spans)
    at=0
    candidates=[]
    for i,n in spans:
        a,b=raw[at:at+n],corrected[at:at+n]
        at+=n
        codes=(a+b).argmax(-1)
        word=''.join(m.inv[k] for k in codes)
        if (len(word)!=n or not allowed(x,i,word) or SPECIFIC.search(word)
                or any(c in word for c in '会把就都又再将还去过是有也很要')
                or not stable(x,x[:i]+word+x[i:]) or word in x[max(0,i-4):i+4]):
            continue
        hit=np.minimum(a,b)[np.arange(n),codes]
        if hit.min()<.37 or np.exp(np.log(hit).mean())<.72:
            continue
        if not np.array_equal(a.argmax(-1),b.argmax(-1)):
            continue
        l,r,whole,inner=bridges(m.index,x,i,word)
        if not (whole>=3 or l and r or inner>=3):
            continue
        if any(m.index.distance(c,d)==0 for c,d in ((word[0],x[i-1]),(word[-1],x[i]))):
            continue
        proposed=verify(m,x,i,[dict(word=word)])[0]
        if (proposed['pref']<3.1 or proposed['gain']<9 or proposed['lowest']<-1.2 or
                proposed['anchor']<-1.25 or min(proposed['left'],proposed['right'])< -1):
            continue
        candidates.append((i,word))
    if len(candidates)==1:
        return candidates[0]


class Editor(Candidate):
    def __init__(self,folder,threads=4,backend='auto',*,faithful=True):
        super().__init__(folder,threads,backend,faithful=faithful)
        self.semantic=Cache(self.folder,self.config,self.threads,self.index,backend)

    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None,faithful=None):
        m=self.semantic
        active=(self.faithful if faithful is None else faithful) and not terms and all(t is None for t in (pcm,segments,reviews))
        m.local.capture=active
        m.local.saved=None
        try:
            out,trace=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms,faithful=faithful)
            m.local.capture=False
            if not active or any(trace.get(k) for k in SKIP) or not isinstance(text,str):
                return out,trace
            x,y=clean(text),clean(out)
            if len(x)<6 or len(x)>86:
                return out,trace
            if x!=y and len(y)>len(x):
                i,j,k=changed_region(x,y)
                w=y[i:k]
                if j==i and not trace.get('copiedSpan'):
                    count=0
                    pos=0
                    for pos,c in enumerate(text):
                        if clean(c):
                            count+=1
                        if count==i:
                            break
                    stop=text[pos+1:pos+2]
                    if ((not HAN.fullmatch(stop) and (len(w)<2 or x[i-1] in GRAMMAR)) or
                            len(w)==1 and (w in '所亦更就去能有很' or x[i-1] in '有没有无') or
                            (len(w)>2 and x[i-1] in '的了呢吗吧')):
                        for key in ('textRestored','textMulti','textCharacters'):
                            trace.pop(key,None)
                        trace['keepPause']=1
                        return text,trace
            if (not OPEN.fullmatch(text) or REPEAT.search(text) or SPEECH.search(text) or PERSONAL.search(text)
                    or TITLE.search(text) or DIFFERENT.search(text)):
                return out,trace
            if (len(y)==len(x) and x!=y and
                    any(a!=b and (a in '有没有无他她它你我' or b in '他她它你我') for a,b in zip(x,y))):
                trace['keepSubject']=1
                return text,trace
            if x==y:
                same=echo(m,text)
                if same:
                    trace.update(copiedSpan=1,textRestored=1,textMulti=1,textCharacters=len(same)-len(text))
                    return same,trace
            if (x==y or len(y)>len(x)) and not forbidden(text) and not LITERAL.search(text):
                m.load()
                seq=m.encode(text)
                saved=m.local.saved
                logits=saved[1] if saved and saved[0]==seq else m.predict([seq])[0]
                replaced=spelling(m,text,logits)
                if replaced!=text and (x==y or trace.get('textRestored')):
                    if x==y and text==out:
                        trace['maskedReading']=1
                        return replaced,trace
                    if trace.get('textRestored'):
                        for key in ('textRestored','textMulti','textCharacters'):
                            trace.pop(key,None)
                        trace['maskedReading']=1
                        return replaced,trace
                    if x==y and out.startswith(text):
                        trace['maskedReading']=1
                        return replaced+out[len(text):],trace
                if (x==y and eligible(text) and not DANGEROUS.search(text) and
                        not trace.get('keepReading') and not trace.get('keepCompound')):
                    span=strong_gap(m,text)
                    if span:
                        i,word=span
                        trace.update(textRestored=1,textCharacters=len(word),textMulti=1,strongGap=1)
                        return text[:i]+word+text[i:],trace
            return out,trace
        finally:
            m.local.capture=False
            m.local.saved=None

