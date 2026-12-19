"""Propose one contiguous insertion from the supplied string. No audio or lookup service."""
import math
import re
import numpy as np
from collections import defaultdict
from phonetic13 import HAN, clean, forbidden, PARTICLES
from context12 import safe_change, NUMBER, MODAL, CONTRAST
from recovery16 import probabilities
from engine import NOT, REPEAT, STRONG
from semantic15 import LITERAL
from audio17 import CONDITION, PERSONAL, TITLE, RISK

CLAIM=re.compile(r'原样|别名|简称|有意|故意|缩写|原文|名字|名叫|叫做|笔名|昵称|专有|怎么写|姓|取名|绰号|代号|'
                 r'改成|改为|不对|说错|口误|改口|更正|纠正|还是说|听成|有人说|重复|举例|号叫|名为|作文题|'
                 r'付款|账号|收件|证件号|密码|验证码|登录名|授权|支付|收款|转账|身份证号码|剂量|药物|药量|汇款')
UNSAFE=re.compile(r'不|无|没|莫|勿|否|别|却|未|只|先|再|确定|而非|的是|可能|一定|同意|必须|曾经|已经|准许|'
                  r'收款|授权|联系|开通|删除|关闭|拒绝|务必|执行|通知|您|我|他|她|它|你|咱|们|的确|知道|认为|'
                  r'零|〇|壹|贰|叁|百|千|万|以后|之前|之间|当时|刚才|及时|是否|先生|女士|经理|老师|译文|抱歉')
BREAK=re.compile(r'[^一-鿿，,。？！、；：！?! ]')
REPETITIVE=re.compile(r'([一-鿿]{2,6})\1')


def eligible(text):
    return (7<=len(text)<=86 and not BREAK.search(text) and not CLAIM.search(text) and
            not forbidden(text) and not LITERAL.search(text) and not REPEAT.search(text)
            and not PERSONAL.search(text) and not REPETITIVE.search(text))


def allowed(x,i,word):
    if (not word or len(word)>8 or not HAN.fullmatch(word) or not 1<=i<len(x)
            or word[0]==x[i-1] or word[-1]==x[i] or not HAN.fullmatch(x[i-1])
            or (not HAN.fullmatch(x[i]) and x[i] not in '，。、；：,。')
            or set(word)<=PARTICLES or UNSAFE.search(word) or NUMBER.search(word)
            or re.search(r'(.)\1',word) or x[i-1:i+1] in word):
        return False
    y=x[:i]+word+x[i:]
    return (not forbidden(y) and not REPETITIVE.search(y) and safe_change(x,y)
            and all(r.findall(x)==r.findall(y) for r in (NOT,MODAL,CONDITION,TITLE,PERSONAL,RISK,CLAIM)))


def locate(model,x,p,prior):
    positions=[]
    for i in range(2,len(x)-1):
        if not HAN.fullmatch(x[i-1]) or (not HAN.fullmatch(x[i]) and x[i] not in '，,') or not model.clear_boundary(x,i):
            continue
        odds=math.log(max(1e-9,float(prior[i,1:].sum()))/max(1e-9,float(prior[i,0])))
        loc=float(p[i])
        score=.4*max(-10,min(12,loc))+.85*max(-9,min(10,odds))
        positions.append((score,i,loc,odds))
    return sorted(positions,reverse=True)


def lexical(model,x,i,n,p):
    """Use the existing word inventory to propose completions across a cut."""
    if not 2<=n<=4:
        return []
    if not hasattr(model,'_lexical'):
        table=defaultdict(list)
        for term in model.index.words:
            if not 3<=len(term)<=5 or not all(c in model.vocab for c in term):
                continue
            for k in range(2,len(term)):
                for j in range(len(term)-k+1):
                    left,right=term[:j],term[j+k:]
                    table[k,left,right].append((term[j:j+k],[model.vocab[c] for c in term[j:j+k]]))
        model._lexical=table
    found={}
    for a in range(min(i,5-n)+1):
        for b in range(min(len(x)-i,5-n-a)+1):
            if a+b==0:
                continue
            for word,ids in model._lexical.get((n,x[i-a:i],x[i:i+b]),()):
                found[word]=ids
    if not found:
        return []
    codes=np.asarray(list(found.values()))
    prob=p[np.arange(n),codes]
    score=np.log(prob.clip(1e-12)).mean(-1)
    return [codes[k].tolist() for k in score.argsort()[-5:] if score[k]>-6.2 and prob[k].max()>.035]


def directional(model,rows,i,sizes,output):
    # Start at one surviving edge. In a long hole the nearest character may
    # be easy to predict even when the full-span marginal is diffuse.
    trials=[]
    for j,n in enumerate(sizes):
        if 2<=n<=5:
            for direction in (1,-1):
                trials.append((j,direction,rows[j].copy(),[]))
    for step in range(5):
        if not trials:
            return
        if step:
            scores,_=model.hidden([t[2] for t in trials])
        remaining=[]
        for k,(j,direction,row,path) in enumerate(trials):
            size=sizes[j]
            pos=step if direction==1 else size-step-1
            dist=probabilities(scores[k,i+1+pos]) if step else output[j][0][pos]
            idx=int(dist.argmax())
            if dist[idx]<.09 or not HAN.fullmatch(model.inv[idx]):
                continue
            row[i+1+pos]=idx
            path.append(float(dist[idx]))
            if step+1==size:
                yield j,row[i+1:i+1+size],path
            else:
                remaining.append((j,direction,row,path))
        trials=remaining


def contextual(model,x,i,sizes):
    """Iterative confidence decoding, retaining full-mask evidence for each position."""
    seq=model.encode(x)
    rows=[seq[:1+i]+[4]*n+seq[i+1:] for n in sizes]
    first,corrected=model.fill(x,[(i,n) for n in sizes])
    offsets=np.cumsum([0]+sizes)
    output={}
    for index,n in enumerate(sizes):
        a,b=offsets[index:index+2]
        base=first[a:b]
        p=corrected[a:b]
        mixed=.55*base+.45*p
        output[index]=(mixed,base,p)
    edge=defaultdict(list)
    for j,ids,trace in directional(model,rows,i,sizes,output):
        edge[j].append((ids,trace))
    paths={j:[] for j in output}
    active=list(output)
    for step in range(max(sizes)):
        if step and active:
            logits,_=model.hidden([rows[t] for t in active])
        pending=[]
        for j,t in enumerate(active):
            n=sizes[t]
            buf=rows[t]
            positions=[k for k in range(n) if buf[i+1+k]==4]
            if not positions:
                continue
            values=(output[t][0] if step==0 else probabilities(logits[j,i+1:i+1+n]))
            k=max(positions,key=lambda pos:values[pos].max())
            idx=int(values[k].argmax())
            conf=float(values[k,idx])
            if not HAN.fullmatch(model.inv[idx]) or conf<.035:
                continue
            paths[t].append(conf)
            buf[i+1+k]=idx
            if len(positions)>1:
                pending.append(t)
        active=pending
        if not active:
            break
    for j,n in enumerate(sizes):
        p,base,rebuilt=output[j]
        options=[rows[j][i+1:i+1+n],base.argmax(1).tolist(),rebuilt.argmax(1).tolist()]
        options.extend(ids for ids,trace in edge[j])
        extras=lexical(model,x,i,n,p)
        seen=set()
        for ids in options+extras:
            if 4 in ids or min(ids)<5:
                continue
            word=''.join(model.inv[idx] for idx in ids)
            if len(word)!=n or word in seen or not HAN.fullmatch(word):
                continue
            seen.add(word)
            a=np.arange(n)
            local=p[a,ids].clip(1e-10)
            trial=paths[j] if ids==options[0] else next((v for u,v in edge[j] if u==ids),local)
            yield dict(word=word,plain=float(np.log(local).mean()),weak=float(local.min()),
                       decode=float(np.log(trial).mean()),floor=float(min(trial)),
                       paths=options.count(ids))


def verify(model,x,i,candidates):
    """Mask every inserted character and the two adjacent original anchors individually."""
    specs=[(x,i,0)]+[(x[:i]+r['word']+x[i:],i,len(r['word'])) for r in candidates]
    rows,task=[],[]
    for j,(text,pos,n) in enumerate(specs):
        ids=model.encode(text)
        for t in range(pos,pos+n+2):
            row=ids.copy()
            row[t]=4
            rows.append(row)
            task.append((j,t,ids[t]))
    estimates=[[] for _ in specs]
    for a in range(0,len(rows),8):
        logits,_=model.hidden(rows[a:a+8])
        for logit,(j,t,idx) in zip(logits,task[a:a+8]):
            v=probabilities(logit[t])
            estimates[j].append(math.log(max(1e-10,float(v[idx]))))
    for j,rec in enumerate(candidates,1):
        estimate=estimates[j]
        inner=estimate[1:-1]
        left,right=estimate[0]-estimates[0][0],estimate[-1]-estimates[0][1]
        rec.update(links=sum(inner)/len(inner),lowest=min(inner),left=left,right=right,
                   anchor=estimate[0]+estimate[-1],gain=left+right)
    # Candidate quality shares the original pairwise preference model.
    for k in range(0,len(specs),8):
        _,states=model.hidden([model.encode(t) for t,_,_ in specs[k:k+8]])
        if k==0:
            features=[]
        for h,(text,pos,n) in enumerate(specs[k:k+8]):
            joined=np.concatenate([s[h] for s in states],-1)
            end=pos+n+1
            a,b=joined[pos],joined[end]
            mid=joined[pos+1:end].mean(0) if n else (a+b)*.5
            outer=(joined[pos-1]+joined[end+1])*.5
            features.append([a,b,mid,outer])
    from recovery16 import gelu
    a,b,m,d=gelu(model.linear(np.array(features),'project')).transpose(1,0,2)
    z=np.concatenate([a,b,a*b,m,d],-1)
    values=model.linear(gelu(model.linear(z,'nearby')),'utility').ravel()
    for value,rec in zip(values[1:],candidates):
        rec['pref']=float(value-values[0])
    return candidates


def options(model,x,i,prior):
    arr=[]
    for rec in contextual(model,x,i,list(range(1,9))):
        w=rec['word']
        n=len(w)
        if not credible(model,x,i,w):
            continue
        if not rec['paths']:
            # An anchored lexical item can have low simultaneous-mask
            # probability but two highly predictable surrounding characters.
            if not (2<=n<=4 and bridges(model.index,x,i,w)[2]>=3):
                continue
        elif rec['plain']<(-.23 if n==1 else -2.45) or rec['decode']<-.86 or (n>=4 and rec['paths']<2):
            continue
        rec.update(width=float(prior[i,n]),att=model.attached(x,i,w),
                   valid=bool(allowed(x,i,w)))
        arr.append(rec)
    return verify(model,x,i,arr) if arr else []


# An otherwise plausible noun, command or qualification can change a fact.
SPECIFIC=re.compile(r'先生|女士|医院|银行|机场|省|市|国|年|月|星期|公司|中心|价格|金额|分钟|时间|人员|'
                    r'主任|机构|部门|操作|退款|药|学校|账户|账号|人名|助理|删除|清理|更改|更新|替换|更换|'
                    r'增加|降低|突然|使用|正在|或者|其实|就是|比如|如说|当然|然后|应该|直接|肯定|但是|'
                    r'一定|认为|不要|继续|简单|基本|特别|立刻|马上|提前|等等|之类|结束|开始|打开|保存|'
                    r'那么|这么|具体|今天|明天|昨天|还是|现在|主要|已经|更加|简单|政治|可能')
DANGEROUS=re.compile(r'执行|撤销|交易|付[款钱]|审批|删掉|提交|发给|转给|收件|批[准示]|医生|病人|服用|药剂|'
                     r'剂量|联系人|收款|信用卡|银行卡|快递|公章|合同|人名|地址|密码|账户|证件|账号')


def bridges(index,x,i,w):
    """Measure lexical support crossing each side, ignoring words that were already intact."""
    y=x[:i]+w+x[i:]
    j=i+len(w)
    left=right=attached=inside=0
    for a in range(max(0,i-4),j):
        for b in range(max(i+1,a+2),min(len(y),a+5)+1):
            if y[a:b] not in index.words:
                continue
            inside=max(inside,b-a)
            if a<i:
                left=max(left,min(b,j)-i)
            if b>j:
                right=max(right,j-max(i,a))
            if (a<i and b>=j) or (a<=i and b>j):
                attached=max(attached,b-a)
    return left,right,attached,inside


def credible(model,x,i,w):
    """Admit a content word, never expand a free-standing restart or contrast."""
    if (not allowed(x,i,w) or SPECIFIC.search(w) or DANGEROUS.search(x) or
            w in x[max(0,i-4):i+4] or w.startswith(('和','或','的','也','了','都','去','是','有','在','要','并','将','能'))
            or w.endswith(('都','了','会','再','也','要','去','就','能','很','还','跟','将','让','想','给','个','可能','进行'))):
        return False
    if any(model.index.distance(a,b)==0 for a,b in ((x[i-1],w[0]),(x[i],w[-1]))):
        return False
    if '大学' in w and x[i-1]+w[-1] not in x and x[i-1]+'大' not in x:
        return False
    if model.index.words.get(x[i-1:i+1],0)>=6 and bridges(model.index,x,i,w)[2]<3:
        return False
    return True


def decide(model,x,i,loc,odds,candidates):
    ranked=[]
    for r in candidates:
        word=r['word']
        n=len(word)
        if not r['valid'] or not credible(model,x,i,word):
            continue
        l,b,whole,inside=bridges(model.index,x,i,word)
        if r['pref']<3.35 or r['anchor']<-4.3 or r['gain']<3.4 or r['links']<-.36 or r['lowest']<-.8:
            continue
        if min(r['left'],r['right'])< -1.6:
            continue
        if not r['paths']:
            if (whole>=3 and r['gain']>=12 and min(r['left'],r['right'])>3 and
                    r['links']>-.18 and r['anchor']>-.45 and odds>.9 and r['pref']>3.5):
                ranked.append((-.42,word))
            continue
        if n==1:
            if (r['paths']<2 or r['plain']<-.23 or r['links']<-.25
                    or (not whole and (r['pref']<4.4 or r['plain']<-.03))
                    or (r['width']<.025 and r['gain']<10)):
                continue
        else:
            connected=(r['gain']>15 and r['paths']>=4 and r['links']>-.12 and r['plain']>-.23 and l and b)
            if (r['gain']<4.5 or r['pref']<3.65 or r['anchor']<-2.7 or
                    ((odds<-.65 or (n>=3 and r['pref']<4.05)) and not connected)
                    or r['plain']<-2.45 or r['decode']<-.86):
                continue
            if not whole and not (l and b or max(l,b)>=2 or inside>=3 or
                                  (inside>=2 and r['pref']>4.1 and r['paths']>=4 and r['plain']>-.7)):
                continue
            if (n>=4 and (r['paths']<3 or inside<3 or not (l and b) or r['links']<-.10)
                    and not (whole and r['paths']>=2)):
                continue
            if not whole and (r['paths']<3 or r['decode']<-.32 or r['plain']<-1.12):
                continue
        lexical=.35*bool(whole)+.32*(whole>=3)+.18*bool(l and b)+.10*max(0,inside-2)
        score=(.39*r['plain']+.56*r['decode']+.95*r['links']+.18*r['lowest']+.16*r['anchor']
               +.14*min(r['pref'],6)+.04*min(5,r['paths'])+.12*math.log(r['width']+1e-7)
               +lexical-.107*abs(n-2)+.08*min(3,n-1))
        if n>=2 and r['plain']>-.15 and r['paths']>=4:
            score+=.22
        if n==3 and l and b and r['floor']>.92 and min(r['left'],r['right'])>3:
            score+=.54
        ranked.append((score,word))
    ranked.sort(reverse=True)
    if not ranked:
        return
    score,word=ranked[0]
    if score<-.50:
        return
    if len(ranked)>1 and score-ranked[1][0]<.21:
        other=ranked[1][1]
        # Prefer the minimum change when both candidates are nested.
        a,b=sorted((word,other),key=len)
        if len(a)>=2 and (b.startswith(a) or b.endswith(a) or
                          len(a)==2 and len(b)==3 and a[0]==b[0] and a[-1]==b[-1]):
            word=a
        elif score-ranked[1][0]<.09:
            return
    return word


def recover(model,x,p,prior):
    if not eligible(x) or DANGEROUS.search(x):
        return
    ranked=locate(model,x,p,prior)
    if not ranked:
        return
    score,i,loc,odds=ranked[0]
    if (loc<3.4 or score<1.35 or odds< -1.2 or (i==len(x)-2 and loc<5) or
            (len(ranked)>1 and score-ranked[1][0]<.12)):
        return
    proposals=options(model,x,i,prior)
    word=decide(model,x,i,loc,odds,proposals)
    if word:
        return dict(word=word,n=len(word),i=i,score=score)

