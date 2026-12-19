"""Corroborate a cross-segment restart. Retain the later transcript verbatim."""
import re
from difflib import SequenceMatcher
import numpy as np
from acoustic import similarity
from codec import split
from decision import META, NOUN, CONNECTOR
from engine import STRONG, NOT, REPEAT, END
from polish import LITERAL
from stitch import token, clipped, joins
from turns import SECRET

RISK=re.compile(r'[0-9a-zA-Z_％%￥¥]|密码|编号|交易|付款|账号|地址|收款|条款|参数|电话|姓名|日期|航班|口令|禁止|应该先|保留|千万|小心|反复|拒绝')
NUM=re.compile('[零〇一二三四五六七八九十两百千万亿幺]')
COMMAND=re.compile('(?:不要|别再|不许|不能|禁止|取消|一定要|要求|关掉|打开|复制|粘贴|发送|删掉|转给|给我|发出|付款|关机|请勿|撤销|别动|需要你)')
STUB=re.compile('(?:[那这某][个份次种家条件段张位本台]|[的在就有能还这那着先向要去准备给因从把了第到对于说为跟会是能时用]|但是|后来|已经|这个|然后|如果|关于|所以|发现|想要|开始|我的|准备|原来|因为|觉得|那个|之后|其实|本来|可能|打算)$')
DONE=re.compile('(?:了吗|了啊|过了|到了|回来啦|来了|谢谢|晚安|再见|得很|完了|好吧|没事|真的|再说|等一下|稍等|不行|可以|知道了|怎么了|过吗|啊|呀|吧|吗|呢|啦|嘛)$')
PLACE=re.compile('(?:去|回|来|在|到|往|等|看|找|见|喜欢|负责|问|买)[一-鿿]{1,6}$')


# A repeated complete statement is sometimes the topic of the following clause.
# This veto must run before both the acoustic join and the two text editors.
CLAUSE=re.compile('^(?:的(?:消息|时候|原因|意义|说法|解释|目的|理由|安排|计划|建议|事)|这[一件种]?事|这一点|因为|所以|但[是我他她]|不过|可[我是]|然后|而且|只是|如果|你也|我[还想觉也]|那[就是]|他也|大家|才是)')
NOMINAL=re.compile('^(?:的(?:人|朋友|妈妈|爸爸|姐姐|哥哥|家|同事|同学|地方|伙伴|老师|东西|孩子|父母|那个|那家))')
FINISHED=re.compile('(?:完了|来了|到了|走了|好了|同意|答应|知道|见过|看过|去过|没问题|完成|结束|挺好|喜欢|很[一-鿿]{1,3}|[对错冷暖热难远近贵忙慢快]了?)$')
NEUTRAL=re.compile('(?:[上下]一次|[上下]次|[上下]回|那时候|那个时候|这时候|这个时候|有时候|有时|那会儿?|这会儿?|的时候)')
FRAGMENT=re.compile('(?:准备|我想|打算|觉得|正在|本来|都|想|就|先|得|在|跟|上|向|对于|的|那|这|是|说|能|对|很|个|还|还没|需要|关于|要|应该|但是|还有|一起|好像|好像是|可能)$')


def barriers(parts,pcm):
    """Return segment and token boundaries across which no patch is permitted."""
    raw=np.frombuffer(pcm,dtype='<i2') if pcm is not None else None
    offset=0
    for i,(p,q) in enumerate(zip(parts,parts[1:])):
        a,m=split(p['text'])
        offset+=len(a)
        b,t=split(q['text'])
        n=len(a)
        if not 2<=n<=24 or len(b)<3 or a[:2]!=b[:2] or q['start']-p['end']<75:
            continue
        x=''.join(a)
        complete=bool(m and END.search(m[-1]))
        if not complete:
            continue
        if (raw is not None and not re.search('[!?！？]',p['text']) and
                clipped(raw[round(p['start']*16):round(p['end']*16)])):
            continue
        stem=n
        while stem>1 and a[:stem]!=b[:stem]:
            stem-=1
        if stem<n-2:
            continue
        suffix=''.join(b[stem:stem+10])
        if (stem==n and (CLAUSE.search(suffix) or NOMINAL.search(suffix) or
                suffix.startswith('的') and (PLACE.search(x) or x.endswith(('我','你','他','她','们'))) or
                FINISHED.search(x) and t[stem-1] or
                NOT.search(x) and not (STUB.search(x) or FRAGMENT.search(x)) and
                re.match('这|那|的|也|他|她|我',suffix) or
                COMMAND.search(x) or re.search('[吗呢吧呀]$',x)) or
                stem<n and x[stem:] in ('过','了','啦','过了','了吗','吧','吗') and
                (NOUN.search(suffix) or CLAUSE.search(suffix) or suffix.startswith('的'))):
            yield i+1,offset


def reduced(text):
    def temporal(m):
        t=m[0]
        if '次' in t or '回' in t:
            return t[0]+'次'
        return t.replace('个','').replace('会儿','时').replace('会','时').replace('时候','时')
    text=NEUTRAL.sub(temporal,text)
    text=re.sub('没(?:有)?','没',text)
    text=re.sub('([爸妈哥姐弟妹爷奶叔姨])(?:他|她)',r'\1',text)
    return re.sub('其实|是(?=想|说|打算|准备|要|觉得)|那个(?=时候)|了(?=这|那)','',text)


def second_read(a,b,c,sim):
    """Accept mild grammatical variation only if a joint decode heard both turns."""
    n=len(a)
    x=''.join(a)
    if n<4 or sim is None or not np.isfinite(sim) or sim<.635 or len(b)<n+2 or not re.fullmatch('[一-鿿]+',x):
        return False
    j=max(range(max(2,n-2),min(len(b)-2,n+2)+1),
          key=lambda k:(fit(reduced(x),reduced(''.join(b[:k]))),fit(a,b[:k]),-abs(n-k)))
    stem=''.join(b[:j])
    tail=''.join(b[j:j+6])
    if (a[:2]!=b[:2] or NOT.findall(x)!=NOT.findall(stem) or
            NUM.findall(NEUTRAL.sub('',x))!=NUM.findall(NEUTRAL.sub('',stem)) or
            re.search('[零〇二三四五六七八九十两百千万亿幺]',x+stem) or
            CLAUSE.match(tail) or NOUN.match(tail) or CONNECTOR.match(tail) or
            FINISHED.search(x)):
        return False
    # A single matching common start is insufficient. The new transcript
    # must independently contain both the incomplete prefix and its expansion.
    width=min(j+4,len(b),14)
    aligned=any(fit(a,c[:r])>=.74 and c[r:r+width]==b[:width]
                for r in range(max(n-2,2),min(n+2,len(c)-width)+1))
    if not aligned:
        return False
    if x==stem:
        return bool(sim>=.70 and n>=5 and (FRAGMENT.search(x) or
                    re.search('没.$|不.$',x) and not NOT.search(tail)))
    if reduced(x)==reduced(stem) and len(reduced(x))>=4:
        return bool(fit(x,stem)>=.72 and (not NOT.search(x) or sim>=.71))
    if NOT.search(x) or NUM.search(x):
        return False
    if n>=5 and a[:-1]==b[:n-1] and c[:n]==b[:n] and sim>=.70:
        return True
    # Allow one trailing filler and a determinative particle change.
    def simple(v):
        return re.sub('(?:这个|那个|的)','',re.sub('(?:是|都|要|会|先|就|还|想|给|在|一个)$','',v))
    s=simple(x)
    return len(s)>=5 and s==simple(stem) and fit(x,stem)>=.70 and bool(FRAGMENT.search(x))

def fit(x,y):
    return SequenceMatcher(None,x,y,autojunk=False).ratio()


def check(a,b,c,parts,head,following,stats):
    n=len(a)
    if not c or not 2<=n<=20 or len(b)<n+2:
        return False
    x=''.join(a)
    near=''.join(b[:n+6])
    if (STRONG.search(x) or COMMAND.search(x) or RISK.search(x) or SECRET.search(x)
            or META.search(x+near) or REPEAT.search(x+near) or DONE.search(x)):
        return False
    # A sentence-end mark is common on partial ASR results. A real completed
    # clause with a possessive continuation or a reason is a counterexample.
    full_stops=split(parts[0]['text'])[1]
    match=max(range(max(1,n-2),min(n+2,len(b)-2)+1),key=lambda k:(fit(a,b[:k]),-abs(k-n)))
    prefix=b[:match]
    stem=''.join(prefix)
    tail=''.join(b[match:match+7])
    complete=bool(full_stops and END.search(full_stops[-1]))
    if (NOUN.match(tail) or CONNECTOR.match(tail) or
        tail.startswith('的') and (PLACE.search(x) or x.endswith(('们','我','你','他','她','它'))) or
        tail.startswith(('所以','因为','然而','但是','可是','不过','而且','还是','所以说')) or
        re.search('。|！|？|；',''.join(split(parts[1]['text'])[1][:match]))):
        return False
    cut=clipped(head)
    value=similarity(head,following)
    stats['acousticChecks']+=1
    reliable=value is not None and value>=.75
    if reliable:
        stats['acousticMatches']+=1
    if second_read(a,b,c,value):
        stats['confirmedRestart']+=1
        return True
    if (NOT.findall(x)!=NOT.findall(stem) or NUM.findall(x)!=NUM.findall(stem) or
            (NUM.search(x) or NOT.search(x)) and x!=stem):
        return False
    score=fit(a,prefix)
    # Verify content in a new decoding, allowing punctuation, one lost
    # syllable or a different word boundary, but never use it as output.
    width=min(match+3,len(b),14)
    target=b[:width]
    run=SequenceMatcher(None,b,c,autojunk=False).find_longest_match(0,len(b),0,len(c))
    echo=any(c[j:j+width]==target and
             (j==0 or fit(a,c[:j])>=.54) for j in range(min(n+3,len(c)-width+1)))
    acoustic_anchor=run.size>=max(3,min(8,n)) and run.a<=2 and run.b<=n+3
    if not (echo or acoustic_anchor):
        return False
    if reliable and cut and (score>=.52 and n>=3 or n==2 and a[0]==b[0] or
                             n>=4 and echo and a[:2]==b[:2]):
        return True
    if NUM.search(x) or NOT.search(x) or n<3:
        return False
    if complete and not cut and not STUB.search(x):
        return False
    if a==prefix:
        return echo and (not complete and n>=4 or bool(STUB.search(x)) and n>=5)
    if not (echo or acoustic_anchor and run.size>=5):
        return False
    # Unfinished syllable, or a filler inserted inside the repeated part.
    if n>=4 and a[:-1]==b[:n-1] and (cut or not complete) and score>=.72:
        return True
    if n>=5 and score>=.78 and a[:2]==b[:2] and (cut or not complete):
        delta=[v for tag,i,j,l,r in SequenceMatcher(None,a,prefix,autojunk=False).get_opcodes()
               if tag!='equal' for v in [*a[i:j],*prefix[l:r]]]
        return bool(delta and all(q in '个啊嗯呃这那就了的是想在去吧来有他她它能后我' for q in delta))
    return False


def blocked(a,b):
    x=''.join(a)
    extra=''.join(b[len(a):len(a)+7])
    return (b[:len(a)]==a and (NOUN.match(extra) or CONNECTOR.match(extra) or
            extra.startswith('的') and PLACE.search(x) or COMMAND.search(x) or DONE.search(x)))


def reconcile(parts,pcm,reviews,stats):
    base=list(joins(parts,pcm,reviews,stats))
    words=[split(p['text'])[0] for p in parts]
    offsets=np.cumsum([0]+list(map(len,words))).tolist()
    raw=np.frombuffer(pcm,dtype='<i2')
    if not isinstance(reviews,dict) or not isinstance(reviews.get('rows'),list):
        return base
    for row in reviews['rows'][:12]:
        if not isinstance(row,dict):
            continue
        i=row.get('i')
        if type(i)!=int or not 0<=i<len(parts)-1:
            continue
        a,b=words[i:i+2]
        p,q=parts[i:i+2]
        l,r=offsets[i:i+2]
        if blocked(a,b):
            base=[(u,v) for u,v in base if v!=r]
            continue
        h=row.get('heard')
        if (not isinstance(h,str) or not 0<len(h)<=512 or row.get('failed') or row.get('timeout')
                or not 80<=q['start']-p['end']<=2350 or not 350<=p['end']-p['start']<=5300
                or re.search('[!?！？:：；;\\n]',p['text']) or LITERAL.search(p['text']+q['text'])
                or row.get('id')!=token(p,q,pcm) or any(l<=v and r>=u for u,v in base)):
            continue
        def signal(s):
            return raw[round(s['start']*16):round(s['end']*16)]
        if check(a,b,split(h)[0],(p,q),signal(p),signal(q),stats):
            stats['extraJoins']+=1
            base.append((l,r))
    return base
