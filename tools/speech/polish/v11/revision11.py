"""Resolve complete multi-step corrections atomically. No inference of missing values."""
import re
from engine import NOT,STRONG,REPEAT
from changes import VERB,CUE,kind,related,BAD,PERSONAL,TAIL,revisions as base
from turns import SECRET,STOP

# "还是" may introduce a final choice after a clear repair cue. It is
# otherwise an unresolved alternative and the ordinary guard stays active.
CUE11=re.compile(CUE.pattern+'|(?:我?刚才)?说错啦|改口说|重新说一下')
MOD=re.compile('(?:那就|应该是|就|最后|最终|还是|我是说){1,2}')
PROHIBIT=re.compile('却|还要|他说|她说|你说|他要|她要|你要|我不同意|要是|假如|除非|还是不是|别|请勿|保留|字面|还是说|记住|分别|另外一个|另一|哪|吗|究竟|分别|各自|选择题|价格|买入|卖出|票价|账户|银行|元钱|药|剂量|预订|地址|电话|车牌|原话|还没|如果|但|还是.*还是|抑或|或者')
UNIT=re.compile(r'([一二三四五六七八九十百两零\d]{1,5})(张|杯|份|个|瓶|间|次|分钟|小时|天|秒|页|本|支|条|件|趟|辆)')
DATE=re.compile('(?:星期[一二三四五六天日]|周[一二三四五六天日]|[今明后]天)')
CLOCK=re.compile('(?:早上|上午|中午|晚上|下午|凌晨|傍晚|今晚|明早)?(?:[一二三四五六七八九十两零]{1,3}|[0-9]{1,2})点(?:半)?')
SUFFIX=re.compile('同时|然后|至于|就行|谢谢|但是|其他|另外|吧|啦|接着|文字|保持|就可以|就好|不用再|请把|再把|不变')
VERBS=re.compile('|'.join(sorted(set(VERB.pattern.split('|')+['改吃','改喝','喝','吃','坐','搭','改坐','订','换乘','定','设在']),key=lambda v:(-len(v),v))))


def argument(x):
    if not x:
        return
    if CLOCK.fullmatch(x):
        return 'time'
    if DATE.fullmatch(x):
        return 'day'
    if (u:=UNIT.fullmatch(x)):
        return 'unit:'+u[2]
    t=kind(x)
    if t=='phrase' and re.search('没|不|也|她|他|你|我|想|应该|再|还|颜色|才|又|但是|现在|原来|还是|昨天|今天|先|已经|而且|后面|前面|能|可以|让|必须',x):
        return
    return t


def chain(w,m,g,score):
    s=''.join(w)
    cues=list(CUE11.finditer(s))
    if not 2<=len(cues)<=5 or any(rx.search(s) for rx in (BAD,STRONG,SECRET,REPEAT,PROHIBIT)):
        return
    offsets=[0]
    for token in w:
        offsets.append(offsets[-1]+len(token))
    ids={offset:i for i,offset in enumerate(offsets)}
    first=cues[0].start()
    if first not in ids:
        return
    verbs=list(VERBS.finditer(s,max(0,first-18),first))
    for v in reversed(verbs):
        original=s[v.end():first]
        group=argument(original)
        if not group or v.start() not in ids or v.end() not in ids:
            continue
        if (v[0]=='定' and not group.startswith('unit:')) or NOT.search(s[max(0,v.start()-5):first]) or (group=='phrase' and v[0] in ('是','为','要','用','先用')):
            continue
        start=ids[v.start()]
        if any(m[i] for i in range(start,ids[first]-1)):
            continue
        for idx,cue in enumerate(cues):
            cursor=cue.end()
            if (fill:=MOD.match(s,cursor)):
                cursor=fill.end()
            keep=cursor
            verb=VERBS.match(s,cursor)
            if verb and verb[0]=='是':
                cursor=keep=verb.end()
                verb=None
            if verb:
                if not related(v[0],verb[0]) and not {verb[0],v[0]}<={'订','定','改订'}:
                    break
                cursor=verb.end()
            if keep not in ids or cursor not in ids:
                break
            end=cues[idx+1].start() if idx+1<len(cues) else len(s)
            if idx==len(cues)-1:
                for j in range(ids[cursor]+1,len(w)):
                    if m[j-1] or SUFFIX.match(s,offsets[j]):
                        end=offsets[j]
                        break
            value=s[cursor:end]
            if (end not in ids or argument(value)!=group or NOT.search(value) or
                    any(m[i] for i in range(ids[cursor],ids[end]-1))):
                break
            if group=='phrase' and not verb and score(ids[v.end()],ids[cursor])<.73:
                break
            if idx+1<len(cues):
                continue
            if (any(STOP.search(t) for t in m[start:ids[end]-1]) or
                any(t is not None and t>=2400 for t in g[start+1:ids[end]]) or
                re.search('[？?]',m[ids[end]-1]) or re.match('不|也不|又|才不|还是|也要|的话|并且不|或者',s[end:])):
                return
            a,b=ids[v.end()],ids[cursor]
            if group=='time' and (day:=PERSONAL.match(original)) and not PERSONAL.match(value):
                a=ids.get(v.end()+day.end(),a)
            elif verb and verb[0]!=v[0] and v[0] not in ('想喝','想要'):
                a,b=start,ids[keep]
            if a<b:
                return a,b
        return


def revisions(w,m,g,score):
    joined=chain(w,m,g,score)
    if joined:
        yield joined
        return
    yield from base(w,m,g,score)
