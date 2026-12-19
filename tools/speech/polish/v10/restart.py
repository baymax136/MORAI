"""Validate spontaneous restarts with a bounded prefix comparison and optional joint ASR."""
import re
import numpy as np
from codec import split
from decision import EMPHASIS, LEXICAL, HARD, NOUN, CONNECTOR, META, allowed_start
from engine import NOT, REPEAT, STRONG
from turns import SECRET
from seams import COMMAND, DONE, FINISHED, CLAUSE, NOMINAL, RISK, STUB, FRAGMENT, PLACE, fit, reconcile
from stitch import token, clipped
from acoustic import similarity

SIDE=re.compile('不同|分别|一边|相反|虽然|相比|各自|问我|你说|他说|口号|比较一下|对比|原话|再说一遍|不是说|但他|换句话说|比起|重复|另一个')
COUNT=re.compile('[零〇二三四五六七八九十百千两万亿幺]|一(?!直|起|般|个|回|次|些|家|下|种|定|点)')
BREAK=re.compile('(?:其实|那个|这个|呃+|嗯+|就是|是想|想|是|在|了|去|还|得|都|要|的|给|到|说|就|把|好像|后来|还有|准备|可能)$')
TIE=re.compile('^的(?:事|同|朋|人|姐姐|哥哥|妈妈|爸爸|邻|那个|这|那|计划|决定|意思|理由|原因|安排|建议|问题)|^(?:所以|因为|但是|不过|而且|如果|可是|就得|代表|的话|的话说|之后才|的意思|的原因|这件事|那就|这句话|的时候)')
END_PHRASE=re.compile('(?:非常|特别|真是|已经|要是|应该|正在|准备|需要|可以|后来|还有|都是|每次|为了|所以|如果|关于|刚好|那个|刚刚|我想|认为|原本|但是|好像|也会|打算|这[份件章句家条张种]|那[份件章句家条张种])$')
PERSON=re.compile('我们|你们|他们|她们|大家|我|你|他|她')
FAMILIES=[
 ('刚刚','刚才','方才'),('想要','打算','准备','计划','想'),('其实','实际上'),
 ('平时','平常','平日'),('这里','这儿','这边'),('那里','那儿','那边'),
 ('明天','明儿'),('周末','双休日'),('当时','那时候','那个时候','那时','那会儿'),
 ('上周','上星期','上个星期'),('下周','下星期','下个星期'),
 ('之前','以前','先前'),('旁边','附近'),('最初','最开始','一开始'),
 ('原来','原先','本来'),('一回','一次'),('每回','每次'),('里面','里'),
 ('喜欢','喜爱'),('前往','去'),('已经','早已'),('十分','很'),('开始','开头')]
SAME={w:group[0] for group in FAMILIES for w in group}
ALIAS=re.compile('|'.join(sorted(SAME,key=lambda v:(-len(v),v))))
WEAK=re.compile('嗯+|呃+|其实|好像是|(?<=[们我你他她])自己(?=最近|平时|也|有点|当时|那时|刚刚)|是(?=打算|想|准备)|(?:那个|这个)(?=[一-鿿])')
FRONT=re.compile('^(我|你|他|她|咱们|我们|大家|他们|你们)(当时|刚刚|原来|后来|之前|今天|最近)')
PRONOUN=re.compile('([爸妈哥姐弟妹爷奶叔姨舅伯姑])(?:他|她)(?=[一-鿿])')


def skeleton(x):
    # Used only for matching. No canonical form is written to the transcript.
    x=PRONOUN.sub(r'\1',x)
    x=re.sub('上一次|上回','上次',x)
    x=re.sub('(?<=[有到])一个','个',x)
    x=re.sub('这个时候','这时',x)
    x=re.sub('的(?=那个|这个)','',x)
    x=ALIAS.sub(lambda m:SAME[m[0]],x)
    x=WEAK.sub('',x)
    x=FRONT.sub(r'\2\1',x)
    return x


def unsafe(x):
    return any(r.search(x) for r in (RISK,SECRET,COMMAND,NOT,COUNT,META,STRONG,REPEAT,SIDE))


def match_lead(lead,rest):
    """Look only a few syllables either side of the predicted break."""
    n=len(lead)
    if not 2<=n<=22 or len(rest)<max(4,n+1) or not re.fullmatch('[一-鿿]+',lead):
        return
    if (unsafe(lead) or DONE.search(lead) or (FINISHED.search(lead) and not lead.endswith(('最近','附近'))) or
        EMPHASIS.fullmatch(lead) or LEXICAL.fullmatch(lead) or SIDE.search(rest[:n+3])):
        return
    stem=skeleton(lead)
    best=None
    for j in range(max(2,n-4),min(n+4,len(rest)-2)+1):
        h=rest[:j]
        if h==lead:
            return j,'same'
        if unsafe(h):
            continue
        v=skeleton(h)
        if (len(v)>=2 and v==stem and (min(j,n)>=3 or n>=4)
                and (fit(lead,h)>=.48 or len(v)>=4)):
            return j,'variant'
        # An aborted syllable may differ from the next complete word.
        if min(len(v),len(stem))>=3 and (v==BREAK.sub('',stem) or stem==BREAK.sub('',v)):
            best=(j,'stub')
    return best


def continues(x,rest,j):
    follow=rest[j:j+10]
    return not (NOUN.search(follow) or NOMINAL.search(follow) or CLAUSE.search(follow) or
            CONNECTOR.search(follow) or TIE.search(follow) or
            follow.startswith('的') and (PLACE.search(x) or x.endswith(('们','我','你','他','她','它'))))


def acceptable(w,m,g,a,b,evidence):
    if not allowed_start(w,m,g,a,b):
        return
    text=''.join(w[a:b])
    after=''.join(w[b:b+30])
    if (not text or len(text)!=b-a or len(text)<2 or
        any('。' in t for t in m[a:b-1]) or SIDE.search(''.join(w[max(0,a-7):a]))):
        return
    found=match_lead(text,after)
    if not found:
        return
    j,kind=found
    if (b+j>=len(w) or not continues(text,after,j) or m[b+j-1] or
            any(HARD.search(t) or '。' in t for t in m[b:b+j-1])):
        return
    weight=evidence(a,b)
    broken=bool(m[b-1] or (g[b] or 0)>=100)
    fragment=bool(END_PHRASE.search(text) or STUB.search(text) or FRAGMENT.search(text))
    if kind=='same':
        if len(text)==2 and broken and weight>.78 and not EMPHASIS.fullmatch(text) and not LEXICAL.search(text+text):
            return 'unfinished'
        if weight>.60 and (broken and len(text)>=4 or len(text)>=3 and fragment or weight>.92):
            return 'unfinished'
    elif kind=='variant':
        if weight>.59 or broken and (len(text)>=5 or fragment) and weight>.24:
            return 'reworded'
    elif broken and weight>.58 and fragment:
        return 'reworded'


REDUP=re.compile('试验|试试|研究|了解|收集|整理|听听|照顾|打听|打扫|练习|学习|锻炼|活动|交流|检查|体会|体验|放松|休息|打扮|处理|商量|考虑|感觉|讨论|欣赏|准备|随便|开心|认识|散步|思考|解释|聊聊|简单|调整|分析|确认|观察|参考|总结|尝试|问问|安排|关注|比较')
KEEP_ROOT=re.compile('快快|清清|太太|天天|年年|明明|慢慢|刚刚|宝宝|家家|妈妈|爸爸|姐姐|哥哥|弟弟|妹妹|好好|看看|说说|谢谢|常常|多多|次次|听听|人人|一点点|行行|试试')
ROLE_LEFT=re.compile('机会|社会|家里|现在|早上|找到|开会|才是|周末|每天|上海|可以|可是|自己|有时|告诉|见到|交给|每个|觉得|开始|喜欢|想想')
ONSET_WORD=re.compile('^[一-鿿](?:得|了|完|过|起来|出来|进去|到|着|成|不动)|^(?:电影|学校|水果|手机|电脑|文件|位置|窗口|游戏|设备|工作|东西|餐厅|视频|音乐|运动|节目|消息|朋友|地方|故事|事情|照片|衣服|办法|资料|内容|产品|房间|空气|系统|任务|特别|网络|设计|需要|听说|通知|联系|语言|发音|颜色|声音|开发|模型|文字|功能|教学|采访|经济|开始|公司|大家|这样|下午|晚上|决定|孩子|界面|电视剧)')


def redup(w,m,a,b):
    s=''.join(w[a:b])
    return bool(b-a==2 and w[a:b]==w[b:b+2] and not m[b-1] and REDUP.fullmatch(s))


def small_starts(w,m,g,support):
    for i in range(1,len(w)-2):
        if w[i]!=w[i+1] or m[i] or m[i+1] or not allowed_start(w,m,g,i,i+1):
            continue
        x=w[i]
        left=''.join(w[max(0,i-4):i+1])
        right=''.join(w[i+1:i+5])
        if (len(x)!=1 or x in '有是与他我你她的行个看想说听试好大人天年多小点常时太对真很会别' or
                unsafe(x) or KEEP_ROOT.search(left+x) or LEXICAL.search(x+x) or
                ROLE_LEFT.search(left[-2:]) or not ONSET_WORD.match(right)):
            continue
        if float(support[i,1])>=.62 and float(support[i+1,1])<.36:
            yield i,i+1,'onset'


def nested(w,m,g,evidence):
    # A long lead, a shorter repeat, then a continuation with the subject omitted.
    # Reconstruct it only when the retained words reproduce the entire first lead.
    for b in range(4,len(w)-5):
        if not m[b-1]:
            continue
        a=b-1
        while a>0 and not m[a-1] and b-a<=16:
            a-=1
        head=w[a:b]
        if len(head)<5 or unsafe(''.join(head)) or evidence(a,b)<.81:
            continue
        for c in range(b+3,min(len(w)-2,b+len(head))):
            if not m[c-1] or head[:c-b]!=w[b:c] or not allowed_start(w,m,g,a,c):
                continue
            for keep in (1,2,3):
                if (PERSON.fullmatch(''.join(head[:keep])) and len(head)-keep>=4 and
                        c+len(head)-keep+1<len(w) and head[keep:]==w[c:c+len(head)-keep] and
                        continues(''.join(head),''.join(head[:keep]+w[c:]),len(head))):
                    yield a+keep,c,'nested'
                    break


def proposals(w,m,g,changes,evidence,support):
    yield from nested(w,m,g,evidence)
    yield from small_starts(w,m,g,support)
    seen=set()
    for a,b,new,p in changes:
        if new or not 2<=b-a<=22 or b>=len(w) or redup(w,m,a,b):
            continue
        reason=acceptable(w,m,g,a,b,evidence)
        if reason:
            seen.add((a,b))
            yield a,b,reason
    # Check a disagreement with the pointer decoder only at a measured pause
    # or lexical boundary, and require supporting encoder evidence.
    for b in range(2,len(w)-2):
        if not (m[b-1] or (g[b] or 0)>=100):
            continue
        for a in range(max(0,b-17),b-2):
            if (a,b) in seen or a and not m[a-1] and w[a]!=w[b]:
                continue
            if evidence(a,b)<.24 or redup(w,m,a,b):
                continue
            reason=acceptable(w,m,g,a,b,evidence)
            if reason:
                yield a,b,reason
                break


def listen(parts,pcm,reviews,stats):
    accepted=list(reconcile(parts,pcm,reviews,stats))
    if not isinstance(reviews,dict) or not isinstance(reviews.get('rows'),list):
        return accepted
    raw=np.frombuffer(pcm,'<i2')
    offsets=np.cumsum([0]+[len(split(r['text'])[0]) for r in parts]).tolist()
    for row in reviews['rows'][:12]:
        i=row.get('i') if isinstance(row,dict) else None
        if type(i)!=int or not 0<=i<len(parts)-1:
            continue
        p,q=parts[i:i+2]
        a,b=offsets[i:i+2]
        heard=row.get('heard')
        if (any(a<=v and b>=u for u,v in accepted) or
                not isinstance(heard,str) or not 1<=len(heard)<=512 or row.get('timeout') or row.get('failed')
                or row.get('id')!=token(p,q,pcm) or not 100<=q['start']-p['end']<=2100
                or not 430<=p['end']-p['start']<=5300 or HARD.search(p['text'])):
            continue
        x=''.join(split(p['text'])[0])
        w,m=split(q['text'])
        y=''.join(w)
        pair=match_lead(x,y)
        if not pair or len(x)<3:
            continue
        j,kind=pair
        if not continues(x,y,j) or j>len(w) or m[j-1] or any('。' in t or HARD.search(t) for t in m[:j]):
            continue
        c=''.join(split(heard)[0])
        width=min(len(y),j+4,14)
        corroborated=any(fit(x,c[:r])>=.72 and c[r:r+width]==y[:width]
                          for r in range(max(2,len(x)-2),min(len(x)+2,len(c)-width)+1))
        if not corroborated:
            continue
        wave=lambda r:raw[round(r['start']*16):round(r['end']*16)]
        sim=similarity(wave(p),wave(q))
        stats['rewordChecks']+=1
        if sim is None or sim<.61:
            continue
        if kind=='same' and (len(x)<5 or sim<.70 or
                not (END_PHRASE.search(x) or STUB.search(x) or FRAGMENT.search(x) or clipped(wave(p)))):
            continue
        if kind=='stub' and (sim<.72 or not FRAGMENT.search(x)):
            continue
        stats['rewordJoins']+=1
        accepted.append((a,b))
    return accepted
