"""Resolve a run of explicit revisions to one argument. Never generate its new value."""
import re
from turns import CUE8, DATE, QUANTITY, VERBS, compatible, category, SECRET, STOP, slot
from engine import STRONG,NOT,REPEAT
from polish import COLOR

CUE=re.compile('(?:我?刚才|我?刚刚)?(?:我?说错了|口误|(?:哦|噢|呃|嗯|啊)?不对(?:不对)?|[啊哦噢]不|不不不|更正一下|我是说|我想说的是|改口|应该是)')
BAD=re.compile('如果|假如|除非|不对劲|不对称|不正确|不对吗|对不对|不对吧|是不是|不对的|条件|或者|否则|分别|不要|不能|假设|取消|也不|不可以|别再|没说|不想|不行|不合适|不应该|到底|为什么|原话|保留原|说过|可能|凭证|支付|汇款|收款|短信|报价|租金')
EXTRA=['改喝','改吃','改订','改选','先用','改约在','约到','调至','减为','改定在','选用','换到','改放在','出发去','改去']
VERB=re.compile('|'.join(sorted(set(VERBS+EXTRA),key=lambda x:(-len(x),x))))
SETS=[
 '吃 点 改吃 换成 改成','喝 点 改喝 换成 改成','订 改订 改成','选 改选 换成 选用 先用 用 换为 改为 改用 改成',
 '定在 约在 改到 约到 安排在 调到 改约在 改定在 调至 换到','放到 放在 改放在 换到 移到',
 '去 到 改去 出发去','换成 设成 设置为 调整为 设为 调到 调至 减为 改为 改成']
FAMILIES=[set(x.split()) for x in SETS]
PERSONAL=re.compile('(?:早上|上午|凌晨|下午|中午|晚上|傍晚|清晨|夜里|今晚|明早)')
TAIL=re.compile('(?:然后|同时|另外|接下来|还要|颜色|再把|不过|不变|谢谢|就行|之后|吧|呀|啊|最后|就好)')
CLOSED=re.compile(r'(?:[一二三四五六七八九十两百千零\d]+(?:张|间|杯|本|套|盒|节|支|个|条|辆|件|瓶|块|架|天|次|人|台|把|页|小时|分钟|毫秒|秒))')


def kind(x):
    if not x:
        return
    if re.fullmatch(COLOR,x):
        return 'color'
    if DATE.fullmatch(x):
        return 'clock' if '点' in x else 'day'
    if CLOSED.fullmatch(x):
        return 'size'+re.sub(r'[一二三四五六七八九十两百千零\d]+','',x)
    if category(x)=='name' and len(x)>=2 and not re.search('你|他|她|我们|另|而且|还有|接着|要是|改了|不能|不对|^的|^再|还要',x):
        return 'phrase'


def related(a,b):
    return compatible(a,b) or any(a in g and b in g for g in FAMILIES)


def chains(w,m,g,score):
    s=''.join(w)
    cues=list(CUE.finditer(s))
    if len(cues)<2 or REPEAT.search(s):
        return
    offsets=[0]
    for word in w:
        offsets.append(offsets[-1]+len(word))
    ids={v:k for k,v in enumerate(offsets)}
    used=0
    for start,first in enumerate(cues[:-1]):
        at=ids.get(first.start())
        if at is None or at<=used:
            continue
        left=at
        while left>used and at-left<16 and (left==at or not m[left-1]):
            left-=1
        verbs=list(VERB.finditer(s,offsets[left],first.start()))
        if not verbs:
            continue
        v=verbs[-1]
        original=s[v.end():first.start()]
        group=kind(original)
        if not group or v.start() not in ids or v.end() not in ids:
            continue
        if v[0] in ('是','为') and group=='phrase':
            continue
        i=ids[v.start()]
        prefix=s[max(0,v.start()-16):v.start()]
        if BAD.search(prefix) or SECRET.search(prefix) or NOT.search(prefix[-4:]) or STRONG.search(prefix):
            continue
        count=0
        answer=None
        # Recognise the entire chain before committing a deletion. A conflicting
        # last correction invalidates previous ones, including an early valid pair.
        for cue in cues[start:start+5]:
            cursor=cue.end()
            if count and cue.start()!=end:
                break
            fill=re.match('(?:其实|应该是|应该|最后|最终|还是|就|那就|我是说){1,2}',s[cursor:])
            if fill:
                cursor+=fill.end()
            verb=VERB.match(s,cursor)
            if verb and verb[0]=='是' and group!='phrase':
                cursor=verb.end()
                verb=None
            keep=cursor
            if verb:
                if not related(v[0],verb[0]):
                    break
                cursor=verb.end()
            if cursor not in ids or keep not in ids:
                break
            j=ids[cursor]
            while j<len(w) and offsets[j]-cursor<14:
                if j>ids[cursor] and (m[j-1] or CUE.match(s,offsets[j]) or TAIL.match(s,offsets[j])):
                    break
                j+=1
            end=offsets[j]
            word=s[cursor:end]
            if kind(word)!=group or SECRET.search(word) or STRONG.search(word):
                break
            if group=='phrase' and not verb and score(ids[v.end()],ids[cursor])<.64:
                break
            if group=='clock' and PERSONAL.search(original) and not PERSONAL.search(word):
                # A bare replacement hour inherits the qualified part of the day.
                if any(x in original for x in ('今天','明天','后天')):
                    break
            count+=1
            if CUE.match(s,end):
                continue
            if count<2:
                break
            scope=s[v.start():end]
            if (BAD.search(scope) or SECRET.search(scope) or STRONG.search(scope)
                    or any(STOP.search(x) for x in m[i:j-1])
                    or any(vv is not None and vv>=2800 for vv in g[i+1:j])
                    or NOT.search(CUE.sub('',scope)) or re.match('也不|才不|不行|取消|不合适',s[end:])):
                break
            a,b=(i,ids[keep]) if verb and v[0]!=verb[0] and not (v[0]=='想喝' and verb[0]=='喝' or v[0]=='想要' and verb[0]=='要') else (ids[v.end()],ids[cursor])
            if group=='clock' and (day:=PERSONAL.match(original)) and not PERSONAL.search(word):
                a=ids.get(v.end()+day.end(),a)
                b=ids[cursor]
            if a>=b or (not any(m[i:j-1]) and score(a,b)<.46 and group=='phrase'):
                break
            answer=a,b,j
            break
        if answer:
            a,b,used=answer
            yield a,b


def revisions(w,m,g,confidence):
    result=list(chains(w,m,g,confidence))
    for a,b in slot(w,m,g,confidence):
        if any(a<j and b>i for i,j in result):
            continue
        area=''.join(w[max(0,a-10):min(len(w),b+10)])
        if BAD.search(area) or SECRET.search(area):
            continue
        result.append((a,b))
    return sorted(result)
