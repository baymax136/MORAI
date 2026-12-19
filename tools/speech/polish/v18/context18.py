"""Local cross-sentence repair. No transcript is kept across requests."""
import re
from audio17 import PERSONAL, TITLE, CONDITION, SKIP, RISK, NOISE
from context12 import safe_change, NUMBER, MODAL, RISK_WORDS
from engine import NOT, STRONG, REPEAT
from phonetic13 import clean, forbidden, fixed, HAN, PARTICLES
from recovery17 import changed_region
from refined17 import DIFFERENT,SPEECH,GRAMMAR,RESTRICT
from semantic15 import LITERAL
from judge18 import scores

EDGE=re.compile(r'[，。！？；：,;!?\n]')
UNSAFE=re.compile(r'各自|不一样|全称|另有|和前|不同|对照|要区分|不等于|分别|对比|而非|而是|简写|写法|简称|'
                  r'缩写|短称|说法|前一|后一|前半|后半|一边|另一|那边|那家|同名|读音|同音|原名|名字|叫做|'
                  r'故意|只写|字面|按字|原字|照着|保留|反例|前者|后者|旧版|旧楼|笔名|之前叫|其实叫|原先|原本|原来|'
                  r'反过来|名字里|应该写|以前叫|不是|不对|算了|我改口|我说错|换成|说反|再改|取消|这两个|以外|两种|也有|'
                  r'单独|单指|小名|谐音|拼音|化名|第二家|第二个|更名|各有|早班.{0,20}晚班|原封|一字不改|不要改|特意|'
                  r'普通|一般的|通用|其他|其它|原有|相同|不同|相似|类似|另有|两类|两套|一种|也叫|一样的|照旧|区分|'
                  r'身份证|密钥|口令|转账|账号|存款|药品|药名|剂量|病历|价格|金额|付款|小数点|银行卡|验证码|'
                  r'[\x60@“”"‘’《》「」\\]|https?://')
BOUNDARY_WORDS=set('着在和与把就的地了是而过这那你我她他它吗吧呀呢也又去来没很能想让到得说要跟先给用从在')
SLOT=re.compile('[一-鿿]{2,}')
DANGER=(NOT,MODAL,NUMBER,STRONG,RISK_WORDS,CONDITION,PERSONAL,TITLE,RESTRICT)
SPEAKER=re.compile(r'(?:^|\n)\s*(?:发言人|说话人|用户|客服|访客|主持人|[甲乙丙丁]|[AB])\d*\s*[:：]')


def blocked(s):
    return (UNSAFE.search(s) or SPEAKER.search(s) or PERSONAL.search(s) or TITLE.search(s)
            or REPEAT.search(s) or DIFFERENT.search(s) or SPEECH.search(s) or forbidden(s) or LITERAL.search(s))


def stable(x,y):
    return safe_change(x,y) and all(rule.findall(x)==rule.findall(y) for rule in DANGER)


def fold(model,text,context):
    """Search only earlier clauses for two ordered, verbatim anchors."""
    s=(context.rstrip()+'。' if context.strip() else '')+text
    start=len(s)-len(text)
    if not 8<=len(s)<=640 or not EDGE.search(s) or blocked(s):
        return []
    pool={}
    index=model.index
    # Keep at most the last 160 codepoints of earlier speech.
    for part in SLOT.finditer(text):
        offset=start+part.start()
        i0=max(0,offset-160)
        edge=max((m.start() for m in EDGE.finditer(s,i0,offset)),default=-1)
        if edge<4:
            continue
        prev=s[i0:edge]
        term=part[0]
        for i in range(1,len(term)):
            # Expand both sides of the gap, requiring exact earlier spelling.
            for j in range(1,len(prev)-2):
                if prev[j-1]!=term[i-1]:
                    continue
                a=1
                while a<min(j,i,6) and prev[j-a-1]==term[i-a-1]:
                    a+=1
                for size in range(2,9):
                    end=j+size
                    if end>=len(prev) or prev[end]!=term[i]:
                        continue
                    b=1
                    while b<min(6,len(term)-i,len(prev)-end) and prev[end+b]==term[i+b]:
                        b+=1
                    before,after=term[i-a:i],term[i:i+b]
                    if set(before)<=BOUNDARY_WORDS or set(after)<=BOUNDARY_WORDS:
                        continue
                    add=prev[j:end]
                    if (not HAN.fullmatch(add) or fixed(add) or RISK.search(add) or NOISE.search(add)
                            or set(add)<=BOUNDARY_WORDS or re.search('我们|本来|刚才|今天|大家|明天|或者|他们|已经|自己的|之前|之后|应该|不能|然后|所以|如果|这个|那个|可以|现在|时候|因为|你们|还有|咱们|我要|可能|还有|这边|里面|知道|觉得',add)
                            or add[0]==before[-1] or add[-1]==after[0]):
                        continue
                    if a+b==2 and (add[0] in BOUNDARY_WORDS or add[-1] in BOUNDARY_WORDS):
                        continue
                    if a+b<=3 and index.words.get(before[-1]+after[0],0)>=9:
                        continue
                    pos=offset+i
                    y=s[:pos]+add+s[pos:]
                    if not stable(s,y):
                        continue
                    score=(a+b,min(a,b))
                    if y not in pool or score>pool[y][0]:
                        pool[y]=score,pos,add,a,b
    if not pool:
        return []
    ranked=sorted(pool.items(),key=lambda z:z[1][0],reverse=True)
    if len(ranked)>1 and ranked[0][1][0][0]==ranked[1][1][0][0]:
        return []
    y,(_,pos,add,a,b)=ranked[0]
    # Ask about the observed word, not padding that extends to a full clause.
    i=max(start,pos-min(a,4))
    j=pos+min(4,b)
    return [(s,y,start,pos,add,i,j,a+b)]


def copied(model,text,context):
    candidates=fold(model,text,context)
    if not candidates:
        return
    s,y,start,pos,w,i,j,n=candidates[0]
    pair=scores(model,[(s,i,j),(y,i,j+len(w))])
    low,high=pair[:,0]
    if high<1 or high-low<1.75 or (n<=3 and low>-2.1) or (n==2 and low>-5):
        return
    if low>1.1 and high-low<4.6:
        return
    # Compare the localized source and hypothesis, never the previous clause alone.
    lo=max(0,pos-47)
    hi=min(len(s),lo+85)
    p=model.evidence(s[lo:hi],y[lo:hi+len(w)])
    if p<(.94 if n<=3 else .77) and not (n>=4 and low<-.4 and high>3 and p>.65):
        return
    return y[start:]


def spelling(model,text,context):
    """Only promote a same-sound spelling seen in a nearby, longer phrase."""
    if len(text)>256:
        return
    s=(context.rstrip()+'。' if context.strip() else '')+text
    if not EDGE.search(s) or blocked(s):
        return
    shift=len(s)-len(text)
    index=model.index
    proposals={}
    # Index current-segment phones, then search earlier occurrences.
    for match in SLOT.finditer(text):
        a=match.start()+shift
        end=max((p.start() for p in EDGE.finditer(s,0,a)),default=-1)
        if end<2:
            continue
        prev=s[max(0,end-160):end]
        for i,c in enumerate(match[0],a):
            if c not in index.p or c in GRAMMAR or fixed(c):
                continue
            for old in re.finditer('[一-鿿]',prev):
                j=old.start()
                d=old[0]
                if c==d or d in GRAMMAR or fixed(d) or index.distance(c,d)!=0:
                    continue
                left=right=0
                while left<min(j,i-a,4) and prev[j-left-1]==s[i-left-1]:
                    left+=1
                while (right<min(len(prev)-j-1,shift+match.end()-i-1,4)
                       and prev[j+right+1]==s[i+right+1]):
                    right+=1
                if not left+right:
                    continue
                y=s[:i]+d+s[i+1:]
                if not stable(s,y) or not model.index.support(y,i,i+1) and left+right<2:
                    continue
                proposals[y]=(i,left+right)
    if len(proposals)!=1:
        return
    y,(i,size)=next(iter(proposals.items()))
    values=scores(model,[(s,i,i+1),(y,i,i+1)])[:,3]
    if values[1]<.6 or values[1]-values[0]<1.6:
        return
    off=max(0,i-64)
    chunk=s[off:off+92]
    ids=model.encode(chunk)
    old,new=ids[i-off+1],model.vocab.get(y[i],1)
    if min(old,new)<5:
        return
    ids[i-off+1]=4
    row=model.hidden([ids])[0][0,i-off+1]
    margin=float(row[new]-row[old])
    if margin>=(4 if size<2 else 1.75) and float(row.max()-row[new])<5:
        return y[shift:]


def apply(model,context,text,value,stats):
    if len(text)>480 or any(stats.get(k) for k in ('fallback','streamFallback','semanticFallback')):
        return value,stats
    x,y=clean(text),clean(value)
    if not x:
        return value,stats
    # A literal, protected field or distinct entity wins over a fluent expansion.
    if x!=y and len(y)>=len(x) and (len(y)>len(x) and UNSAFE.search(text) or not stable(text,value)):
        return text,dict(contextVeto=1)
    if any(stats.get(k) for k in SKIP) and not context and not EDGE.search(text.strip('。！？')):
        return value,stats
    previous=bool(context.strip() or EDGE.search(text.strip('。！？，、,;；?! \n')))
    if previous and len(x)>=3 and len(y)>=len(x) and not blocked(text):
        if x==y or len(y)>len(x):
            match=spelling(model,text,context)
            if match:
                return match,dict(contextSpelling=1)
            match=copied(model,text,context)
            if match:
                added=len(match)-len(text)
                return match,dict(contextCopy=1,textCharacters=added,textRestored=1,textMulti=1)
    if len(y)>len(x):
        i,j,k=changed_region(x,y)
        if j==i and 1<=k-i<=8 and i>0:
            w=y[i:k]
            if len(w)>=2:
                if model.index.words.get(x[i-1:i+1],0)>=4:
                    return text,dict(keepCompound=1)
                if (stats.get('copiedSpan') or (previous and w in x[:i-1])) and len(w)>1:
                    return text,dict(uncertainCopy=1)
                a,b=max(0,i-2),min(len(x),i+2)
                tests=scores(model,[(x,a,b),(y,a,b+len(w))])[:,0]
                if tests[1]<.4 or tests[1]-tests[0]<.75:
                    return text,dict(judgeVeto=1)
    return value,stats

