"""Strict, optional spoken revisions.

Every surviving span belongs to this input. A speaker can repeat an
object while correcting just its attribute. The last revision can also
come before the words "I misspoke". In either case keep the grammatical
frame around the corrected slot. Never promote a preview into dictation.
"""
import re

import dialogrule19
import downstream19
import literalspan19
import reported19
import respect19
import turnrules19 as tr
from phonetic13 import clean
from turnspan19 import (OUT, NEW, CUE, REASON, TRAIL, DIRECT, REPEAT,
                        MULTIPLE, IMPLICIT, render)

# Explicit requests to retain the process apply even after the edit.
# They must veto proposals from the earlier planners as well.
RECORD = re.compile(
    r'(?:每[一]?[条次步个段]|所有|全部|历[次史]|前后|之前|先前|刚才|两次|各个|所有的|整个|完整)'
    r'.{0,8}(?:改口|更正|说法|版本|过程|变动|修改|纠正|变更|内容|表述|记录|经过|话语|痕迹|原话|句子|答案)'
    r'.{0,12}(?:记|写|保留|留[着下]|照录|照抄|录下|显示|列出|存[着档下]|别删|不要删)|'
    r'(?:记住|记录|记下|记上|保留|写下|写出|列[出明]|呈现|显示|存[着档下]).{0,14}'
    r'(?:改口|更正|原话|原句|原文|过程|变更|修改|两[种次个]|先后|所有|每次|之前[的那]|前[者一句]|旧的|痕迹)')
STOP = re.compile(
    r'各自|分别|假如|如果|要是|除非|无论|即使|否则|先别|不要改|两个都|都要|都可以|两种|一个是|选项|两位|'
    r'可能是|没决定|意见|争论|不同意|并非|并不是|不一定|没定|尚未|没想好|等消息|待定|问问|修改前|含义|'
    r'原来是|原计划|曾经|本来|原定|以前|一开始|转述|讲的是|他觉得|她觉得|他说|她说|他们说|你说|'
    r'写着|上面说|照录|照抄|引用|先说|再说一遍|别动|字面|对话|同音|连起来读|不要删|模仿|对照|保留|'
    r'安全|医疗|手术|健康|危害|治疗|过敏|禁止|必须|执行|紧急|保证|批准|密码|开锁|免责|确认后|'
    r'账单|费用|签收|签名|手机|银行|发货|寄到|地址|邮寄|身份证|名字|全名|订单|税务|账号|账号|'
    r'份额|授权|保险|财务|报价|赔偿|欠款|报销|金额|费用|开票|结算|收据|钱|价格|预算|敏感|'
    r'补充一下|或者|其实也|还有一种|备选|同时|各要|除此之外|照样|也想|也要|还要看|两边|两项|不对劲|'
    r'跟刚才|刚才那句话是|大家说|有人|不是不|也不是不|原本|区别|不同|[a-zA-Z%#@+：:《》“”「」『』\r\n]')
UNCERTAIN = re.compile(r'再想|不确定|再考虑|还是算了|算了吧|改不改|有待|是不是|还没|没准|没说错|说得对|'
                       r'说不准|能不能|要不要|再商量|不算数|别[动改]|待确认|待定|等一下再|哪[个样种]|难说|选谁|(?<!不)对不对|不对[呀吗吧？?]')
MEASURE = re.compile(r'(?:[一二三四五六七八九十零〇百千万两0-9]{1,5})(?:个|点|张|位|小时|分钟|节|块|箱|套|批|份|瓶|杯|层|盒|组|号|页|天|周|月|岁|人|条|双|支|台|件|里|轮|名|班|遍|期)')
COUNT = re.compile(r'((?:[一两二三四五六七八九十\d]{1,4})(?:个|节|件|张|批|份|套|只|条|位|次|支|杯|台|部|封|本|把|名|人))\1')
CLASH = re.compile(r'都([一-鿿]{1,2})只\1|让找|请叫找|叫让|请让请|把[^，。]{1,10}(?:锁|关|拉|放|开|挪|移|推|拿)(?:打开|关上|虚掩|放下|拉上|推开)|'
                   r'(老师|师傅|教授|主任|医生|经理|小姐|先生|女士)(?!和|与|还有|以及|跟|及|或|请|再|给|的|找|带|请来|说|叫)[一-鿿]{1,3}\2|[一-鿿]最终还是|(?:总共|一共)是?(?:上|下|前一)[个周月年天]')
REJECT = re.compile(r'说错|口误|错了|不对|不是|换成|改成|说反|更正|应该是|等一下|哎不|哦不|算了|我收回|也不对|就是那个')
HESITATE = r'(?:[嗯呃哦诶唉哎啊呀噢][，,]?){0,3}'
CUE_TOKEN = re.compile(r'^(?:啊|诶|哎|唉|哦|呃|嗯|噢|那|这个|那个|就|就是|哎呀|呀|我|刚才|刚刚|不好意思|'
                       r'口误|说错了?|我收回刚才那句话|不是|[不对]|也不是|算了|等一下|直接|其实|'
                       r'改成|改为|那就|最终|还是|确定是|定为|确定|最后|换成|应该是|准确地说|是|说多了|说少了|'
                       r'我看了下|我看了一下|[，。,、 ])++$')
PREFIX_CUE = re.compile(r'^(?P<extra>啊|哦|呃|诶|哎|嗯|呀|噢|那个|这个|就是|好吧|唉|不好意思|对不起|那个那个)*$')
SAID = re.compile(r'说对了|没有说错|没错|原话|原意|没说错|没记错|是对的|不撤回|别撤回|别改|故意|原样|老师让|(?:老师|同学|小[一-鿿]|经理|师傅)说')
SEPARATORS = '，。,！!；;、 '
N = r'[一二三四五六七八九十零〇两百千0-9]{1,5}'
UNIT = r'(?:个|节|件|张|批|套|位|箱|包|天|本|份|层|个?月|周|小时|分钟|盒|条|名|人|台|页|桶|杯|组|间|趟|只|支|班|把|楼|次|轮|期)'
WORD = '[一-鿿]{2,8}'
SPLIT = re.compile(r'[,，。!?！？；;]')


def keep(text):
    return text, dict(revisionDeferred=1, keepRecord=1, keepArguments=1)


def original(text, proposed):
    """No generated characters, doubled predicates or damaged suffixes."""
    x, y = clean(text), clean(proposed)
    if (not y or y == x or len(y) < .31 * len(x) or len(y) < 4 or len(y) >= len(x)
            or proposed[0] in SEPARATORS or re.search('[，,。][，,。]|的的|是是|把把|要要|给给', proposed)
            or any(y.count(c) > x.count(c) for c in set(y))
            or any(m[0] not in x for p in (COUNT, CLASH) for m in p.finditer(y))):
        return False
    return True


def cleanup(text, result):
    """Veto a malformed join even when an older head likes its score."""
    y, meta = result
    if text == y:
        return result
    # Collapse only an artificial double classifier at a new splice.
    for match in COUNT.finditer(y):
        if match[0] not in text and match[1] in text and text.count(match[1]) == 2:
            y = y[:match.start()] + y[match.start()+len(match[1]):]
            meta = dict(meta, classifierJoin=1)
            break
    for pattern in (COUNT, CLASH):
        if any(m[0] not in text for m in pattern.finditer(y)):
            return keep(text)
    # Keep the last explicit count, including when the old and new
    # numbers are followed by a summary that repeats the same unit.
    groups = {}
    for m in re.finditer('(' + N + ')(' + UNIT + ')', text):
        groups.setdefault(m[2], []).append(m[0])
    for unit, values in groups.items():
        if (len(set(values)) >= 2 and not any(v in y for v in values) and "半"+unit not in y
                and not any(v in unit for v in ('个', '人', '名', '天'))):
            return keep(text)
    if re.search(r'[，,。](?:哎|呃|哦|嗯)?(?:我|刚才我|我刚才)?(?:说|念|记|讲)错了[，,。]', text):
        # An apology placed AFTER the correction can absorb the final word.
        m = re.search(r'[,，]([一-鿿]{2,9})[,，](?:我|我刚才|刚才我)?(?:说|念|记|讲)错了[，,。]', text)
        if m and m[1] not in y and re.search(r'[，,][哦啊哎呃][，,]' + re.escape(m[1]) + r'[，,]',text) and not REJECT.search(m[1]) and m[1] not in ('那个','这个','哎呀'):
            return keep(text)
    if re.search(r'那[件条本套张只份个][，。,！!]', y) and re.search(r'的[一-鿿]{2,6}[，,](?:啊|哎|哦)?不对', text):
        return keep(text)
    if re.search(r'[，,]不[，,].{1,8}[，,].{2,8}[，,].{1,8}[，,]', text) and (y in text or re.search(r'([一-鿿]{2,5})，不，\1',text)):
        return keep(text)
    if re.search(r'((?:小|老|阿)[一-鿿])(?:最终|最后|后来)?还是(?:小|老|阿)[一-鿿]', y):
        return keep(text)
    return y, meta


def agree(plans, a, b, role, fraction=.6):
    if b <= a:
        return False
    return all(sum(k == role for k in p.tags[a:b]) >= fraction*(b-a) for p in plans)


def pair(plans, modes, score=.85, confidence=.49):
    return all(p.mode in modes and p.score >= score and p.minimum >= confidence for p in plans)


def only(parts, role):
    values = [(i, j) for k,i,j in parts if k == role]
    return values[0] if len(values) == 1 else None


def simple(text, plans):
    """Two agreeing planners and one grammatical edit with no stranded tail."""
    a, b = plans
    if not pair(plans, (DIRECT, REPEAT, MULTIPLE, IMPLICIT), .78, .53):
        return
    if a.tags != b.tags or not REJECT.search(text):
        return
    final = only(a.groups, NEW)
    out = [(i,j) for k,i,j in a.groups if k == OUT]
    if not final or not 1 <= len(out) <= 2 or any(k in (TRAIL, REASON) for k in a.tags):
        return
    l, r = out[0]
    start, end = final
    if not r < start or end-start < 2 or any(v > start for _,v in out):
        return
    old, new = text[l:r], text[start:end]
    # "不是…的" can negate a modifier without replacing its noun.
    # A fragment repeated from the retained prefix is not a correction.
    if (old == new or new.endswith('的') and (not old.endswith('的') or new in text[:l])
            or new in text[max(0,l-9):l] and '不是' in text[r:start]):
        return
    if (not 2 <= len(old) <= 13 or SPLIT.search(old+new)
            or re.search(r'我|你|他|她|您|咱|们|必须|一定|不要|不|没|先别|只|过期|已经|还要|否则|应该', old+new)):
        return
    # No verb or intermediate detail may disappear as a generic marker.
    if any(k == CUE and not CUE_TOKEN.fullmatch(text[i:j]) for k,i,j in a.groups):
        return
    if re.search(r'还要|另外|又是|也有|刚才说|说的是|改成|不是|不对|算了|等等|是指|所谓', text[end:]):
        return
    nums = MEASURE.findall(old + new)
    if nums and not (len(nums)==2 and nums[0][-1]==nums[1][-1] or
                     len(out)==2 and re.fullmatch(N+UNIT,old) and re.fullmatch(N+UNIT,new)):
        return
    if any(SPLIT.search(text[i:j]) or j-i>10 for i,j in out):
        return
    if len(out) == 2 and not re.fullmatch(N+UNIT, new):
        return
    if (start > 0 and text[start-1] not in SEPARATORS and not re.search('是|为|成|定|后', text[start-1])):
        return
    y = render(text, a.tags)
    if not y or not clean(y).endswith(clean(text[start:])) and not re.search(r'(?:我|刚才)?说错了',text[end:]):
        return
    return y, 'agreedSpan'


def overt(text, plans):
    """A speaker points back to one unique attribute and supplies its value."""
    m = re.fullmatch(
        r'(?P<before>[^，。,；;！？\n]{4,38})[，,。]' + HESITATE +
        r'(?:(?:我说的|我刚才说的)?不是(?P<old>[一-鿿]{2,6})[，,](?:是|应该是|我是说|我指的是|我说的是)|'
        r'(?:把|将)?(?P<item>[一-鿿]{2,6})(?:改成|换成|改为|改到|改用))'
        r'(?P<new>[一-鿿]{2,7}?)(?:啊|吧|呀)?(?P<rest>[，。,！].*)?', text)
    if not m:
        return
    old, new = m['old'] or m['item'], m['new']
    lead = m['before']
    if lead.count(old) != 1 or new in lead or old in new or new in old or old==new:
        return
    pos = lead.index(old)
    if pos == 0 or old in ('今天','昨天','他们','我们','价格','现在','这里','大家','本人','老师','同学'):
        return
    if (new[0] in '不没给说把叫来去是' or new[-1] in '的了嘛呀' or
            re.search(r'人名|姓|我|你|他|她|这|那|谁|什么|不|没|请|去|别|未|名字|前面|先|应该|确认|只要|不是|口误|其他', old+new)
            or re.search('不|别|没|还要|也要|没有|不要|只是|可以|可能', lead)):
        return
    rest = m['rest'] or ''
    if re.search(r'不对|不是|换成|改成|再换|原来|写错|取消|最后|其实|前后|改回|算了|未定|也用|也行|两边|另外', rest):
        return
    if not pair(plans, (DIRECT, REPEAT, MULTIPLE), .77, .46):
        if not (m['item'] and old[-1] == new[-1] and len(old)==len(new)
                and lead.startswith(('请', '我', '今天')) and '换成' in text):
            return
    elif not agree(plans, *m.span('new'), NEW, .6):
        return
    # A time/colour modifier may share a unit or have a different length.
    # Never change a qualified time to another type of value.
    if re.search('[一二三四五六七八九十两0-9]',old+new) and not (old[:-1]==new[:-1] or old[-1]==new[-1]):
        return
    if len(old) > len(new)+2 or len(new) > len(old)+3:
        return
    return lead[:pos] + new + lead[pos+len(old):] + rest, 'pointedSlot'


def named_total(text, plans):
    """Explicit sequence of revisions ending with one confirmed count."""
    q = re.fullmatch(r'(?P<lead>[^，。！？]{2,22}?)(?P<a>'+N+r')(?P<u>'+UNIT+r')[，,]'
                     +HESITATE+r'不(?:对)?[，,]?(?P<b>'+N+r')(?P=u)[，,]'+HESITATE+
                     r'(?:最后|最终)(?:还是|确定|确认为|决定|定下|就要|改成)?(?:是|用)?(?P<c>'+N+r')(?P=u)(?P<rest>[，。,！].*)?',text)
    if (not q or len(set(q[x] for x in 'abc'))!=3 or MEASURE.search(q['lead'])
            or re.search('不|先别|都要|还要|不要|同样|另|又|必须|绝对|也要',q['lead']+ (q['rest'] or ''))):
        return
    if not pair(plans, (DIRECT, MULTIPLE, REPEAT), .88, .55):
        return
    if not agree(plans, q.start('c'),q.end('c')+len(q['u']), NEW):
        return
    return q['lead']+text[q.start('c'):], 'finalCount'


def tail_slip(text, plans):
    """A correction followed by the speaker's admission of a verbal slip."""
    m = re.fullmatch(r'(?P<head>[^，。；！？]{1,29}?)(?P<old>[一-鿿]{2,7})[，,]' + HESITATE +
                     r'(?P<new>[一-鿿]{2,7})[，,](?:我|我刚才|刚才我)?(?:说|讲|念|记)错了(?P<rest>[，。,！].*)?', text)
    if not m or not pair(plans, (DIRECT, REPEAT), .88, .72):
        return
    out = only(plans[0].groups, OUT)
    if not out or out[1] != m.end('old') or out[0] == 0:
        return
    old, new = text[slice(*out)], m['new']
    if not agree(plans,*out, OUT, .88) or not agree(plans,*m.span('new'), NEW, .9):
        return
    if old in new or new in old or tr.NEG.search(old+new) or MEASURE.search(old+new):
        return
    return text[:out[0]]+new+(m['rest'] or ''), 'lateApology'


def implicit(text, plans):
    """A repeated determiner or abandoned object in a single spoken turn."""
    if not pair(plans,(IMPLICIT,REPEAT),.86,.4):
        return
    if any(k in p.tags for p in plans for k in (TRAIL, REASON)):
        return
    p, q = plans
    start = only(p.groups,OUT)
    other = only(q.groups,OUT)
    if not start or not other or abs(other[0]-start[0])>1 or start[1]!=other[1]:
        return
    i,j=start
    final=[(a,b)for role,a,b in p.groups if role==NEW]
    if not final or final!=[(a,b)for role,a,b in q.groups if role==NEW]:
        return
    l,r=final[0][0],final[-1][1]
    if not j < l or r-l < 3:
        return
    old, link, new = text[i:j],text[j:l],text[l:r]
    if (len(old)>9 or not 2 <= len(clean(old)) <= 8 or len(new)>12
            or not re.fullmatch(r'(?:啊|呃|哎|嗯|就是|那(?:个)?|这(?:个)?|[，, ]){1,7}',link)
            or not re.search('呃|嗯|啊|哎',link)
            or re.search(r'不|未|没|别|应当|又|也|先后|同样|或者|另|原来|应该|[他我她您你咱]|[0-9一二三四五六七八九十两百]',old+new)
            or SPLIT.search(old + new) or new==old or len(set(old+new))<5):
        return
    intro = text[:i]
    frame = re.match(r'这几[位个名]|那几[位个名]|这些|那些|这一[个项批份]|那一[个项批份]',old)
    if (frame and new.startswith(frame[0]) and len(old)>len(frame[0])
            and re.search(r'跟|和|请|给|找|关于|把|让|对|需要|准备|先',intro) and i>=2
            and min(p.minimum,q.minimum)>=.8):
        return intro+text[l:], 'interruptedNoun'
    # An abandoned, ungrammatical beginning followed by the same verb.
    if (re.fullmatch(r'把把[一-鿿]{2,5}就',old) and new.startswith('把')
            and not new.startswith('把把') and not intro and text[r:].startswith(('的话','先','再','拿','给','做'))):
        return text[l:], 'abandonedStart'
    # Retain a demonstrative only once when both heads agree on the
    # repair. A shared classifier must be immediately before the item.
    intro_form = re.search(r'(?:一|两|每|几)(?:份|盆|把|只|张|位|条|件|套|双|个|本|杯|盒|封|束)(这个|那个)$',intro)
    if (intro_form and link.endswith(intro_form[1]) and not new.startswith(('这个','那个')) and len(old)>=2
            and (set(old)&set(new)) - set('的这那个了') and not re.search('是|和|给|或|跟|与',old)):
        return intro+text[l:], 'repeatedDeterminer'


def repeated_measure(text):
    """The second quantity repeats every digit and completes the unit.

    Never estimate, average, create or convert a number. Do not remove
    the added lower bound of a newly spoken interval.
    """
    if re.search('多长|分别|相差|对比|不对|相同|区间是|高于|至少|以外|以[上下]|减去|加上|按|到达|另|补足|曾经|各自|总共|还剩',text):
        return
    opts = []
    for m in re.finditer(r'(?P<t>(?:[一二三四五六七八九十0-9]{1,3})点)(?P=t)(?=钟(?:以后|之后|以前|之前|左右))',text):
        a,b = m.span()
        if a >= 2 and text[:a].endswith(('晚上','中午','上午','早上','下午','傍晚','半夜','夜里','明天','早晨')):
            opts.append(text[:a]+text[a+len(m['t']):])
    for m in re.finditer(r'(?P<n>[一二三四五六七八九十0-9]{1,2})(?P<u>个|位|名|台|件|组|份|只|本|箱|岁|人)'
                         r'[啊嗯呃]?[，,](?P<low>[一二三四五六七八九十0-9]{1,2})(?:到|至)(?P=n)(?P=u)(?:人|学生|同学|员工|孩子|工作人员|左右)?之间', text):
        if m.start()<3 or m['low']==m['n'] or not re.search('基本|大概|差不多|大约|估计|可能|左右|应该',text[:m.start()]):
            continue
        if re.search(r'[一二三四五六七八九十百0-9第每各到至]$',text[:m.start()]):
            continue
        # Restrict interval disfluencies to a small, increasing count.
        def as_number(z):
            if z.isdecimal():
                return int(z)
            return '一二三四五六七八九十'.index(z)+1 if len(z)==1 else 0
        if 1 <= as_number(m['low']) < as_number(m['n']) <= 30:
            opts.append(text[:m.start()]+text[m.start('low'):])
    if len(opts)==1:
        return opts[0],'repeatedMeasure'


def refine(text, plans):
    """A complete restatement after an explicit withdrawal or repetition."""
    if not pair(plans, (DIRECT, REPEAT, MULTIPLE, IMPLICIT), .82, .48):
        return
    m = re.fullmatch(
        r'(?P<head>[^，。！？]{0,26}?)(?P<verb>采用|安排|选用|使用|先做|带上|先练|改用|做成|换成|取用|加上|先去|用|选|去|写|填|带|拿|领|带上|调成|调到)'
        r'(?P<x>[一-鿿]{2,7}?)(?:啊|吧|呀)?[,，。](?P<bridge>[一-鿿,，。]{1,20}?)'
        r'(?P<last>(?P=verb)(?P<y>[一-鿿]{2,7}?))(?P<rest>(?:吧|了|就行|呀|哈)?(?:[，,。！].*)?)', text)
    if not m or m['x']==m['y'] or not agree(plans,*m.span('last'),NEW):
        return
    if not agree(plans,m.start('verb'),m.end('x'),OUT):
        return
    if not re.fullmatch(
            HESITATE+r'(?:(?:不对|改|换|算了|换成|不是|不|改成|也不是|然后)?[，,]?)?'
            r'(?:(?:换成|改成|改|换|还是|不是|直接|先|也|又|再)?(?:做成|用|选|写|填|拿|去|带|练|调成|调到)?[一-鿿]{2,6}(?:吧|啊)?[，,。])?'
            r'(?:唉|啊|嗯|我|那|哎)?(?:不对|不对不对|也不是|还是|也不对|算了|都不合适|口误|我口误|改成|错了|我说错了)[,，。]?(?:直接|最后|最终|最后还是|就|最后就)?', m['bridge']):
        return
    if (re.search(r'到底|给|应该|要是|再说|后来|还是去|还要|也要|而且|不想|不行|选择|其实|本来|需要|换了|等我|刚才|另|一起|之前|之前|以后|如果|不如|比较|因为|所以|说了|他们|你|别|好像|现在|要|准备|想|只有|只能|原来|两边|经过|先后|更好|跟|接着|然后|能否',m['bridge']) or
            re.search(r'不|换|不要|也|再|给|某|都|只|和|跟|但|我|他|她|还|先|别|新|旧|[\d一二三四五六七八九十]',m['x']+m['y']) or tr.NEG.search(m['head'])
            or re.search('还有|都要|再用|也要|和|跟|刚才|改|错|不是|等下|算了',m['rest'])):
        return
    return m['head'] + text[m.start('last'):], 'lastRestatement'



# Closed classes here describe sentence structure. No correction contains
# a word not supplied in the current utterance.
ADMIT = r'(?:啊|哦|哎|呃|呀|噢|诶|嗯)?(?:不对不对|不是|不对|不|口误|说错了|我说错了|算了)'
FINAL = r'(?:那就|最后|最终|干脆|决定|还是|定了|最后还是|最终还是|最后就|最后确定|最后确定是)'
RISKY = re.compile(r'密码|签字|签名|付款|定金|下单|购买|命令|决定权|表态|代表|名额|谁|从前|但愿|算不算|都|全部|'
                   r'那边|有些|那种|这类|最好|也行|以后再|说不好|听说|给[你他她]|受伤|赔|注意|等等|甲方|乙方|'
                   r'不愿|不敢|不能|不得|不用|别|药|保险|发货|要求|订购|准许|应当|授权|必须|否定|建议|不能|还没|确认|计划|先别')


def withdrawal(text, plans):
    """An explicit take-back followed by a complete utterance sharing its frame."""
    m = re.fullmatch(r'(?P<old>[^。！？；，]{5,24})[。，](?:哎|呀|哦|呃)?'
                     r'我(?:先)?(?:收回|撤回)(?:刚刚|刚才|上面)?(?:那|这|上|前面那)一?句(?:话)?[。，]'
                     r'(?P<new>[^。，；！？]{4,26})(?P<rest>[。，！].*)?',text)
    if (not m or not any(p.mode in (DIRECT, MULTIPLE) and p.score>=.95 and p.minimum>=.67 for p in plans)
            or m['old'][:3]!=m['new'][:3] or any(p.search(text) for p in (RISKY,tr.NEG))
            or REJECT.search(m['new']+(m['rest']or''))):
        return
    if not any(sum(k==OUT for k in p.tags[:m.end('old')])>=.7*len(m['old']) and
               sum(k==NEW for k in p.tags[slice(*m.span('new'))])>=.7*len(m['new']) for p in plans):
        return
    return text[m.start('new'):], 'retractedUtterance'


def alternatives(text, plans):
    """Two abandoned options and a final option in the same predicate."""
    # Both initial and final objects have an overt action. A second
    # intervening clause is only droppable if it is exactly another choice.
    pattern = (r'(?P<lead>[^，。！？；]{0,18}?)(?P<act>做成|拿来|设成|排成|写成|改为|换成|选用|排到|安排|先去|先做|用|挑|选|写|看|坐|去|拿|定|要|做)'
               r'(?P<one>[一-鿿]{2,6}?)(?:吧|啊)?[，,](?:'+ADMIT+r'[，,]?)?'
               r'(?P<alter>改|改成|改为|换成|换|要不|还是|先|再|也|直接)?(?P<act2>(?P=act))?(?P<two>[一-鿿]{2,6}?)(?:吧|啊)?[，,]'
               + HESITATE + r'(?P<pivot>不对|不是|也不是|等一下|都不合适|都不好|算了|也不对|不行|两个都不合适)[，,]?'
               r'(?P<confirm>'+FINAL+r'|直接)?(?P<last>(?P=act)?(?P<three>[一-鿿]{2,6}?))(?P<tail>(?:吧|啊|就行)?(?:[，。！].*)?)')
    m = re.fullmatch(pattern,text)
    if not m or m['alter'] in ('再','也') or m['two'] in (m['one'],m['three']):
        return
    if not pair(plans,(DIRECT, REPEAT, MULTIPLE),.55,.48):
        return
    head,tail = m['lead'],m['tail']
    if (REJECT.search(tail) or tr.NEG.search(head) or RISKY.search(head+tail)
            or re.search('先后|还要|另|也要|都要|改回|两个|曾经|再去|都可以|谁的|也行|也好|不想|回头|要看', text)
            or '换' in head+tail or '换' in m['one']+m['two']+m['three']):
        return
    choices = [m['one'],m['two'],m['three']]
    if any(re.search('不|的|去|用|写|做|我|他|你|要|给|和|也|跟|太|最|了|上周|昨天|以前|都|先|还是|之前|安排|[一二三四五六七八九十百两0-9]',t)
           or RISKY.search(t) for t in choices if t not in ('前年','去年','今年','明年','后年')):
        return
    if not m['confirm'] and m['pivot'] not in ('不对','也不对','不是','也不是','算了'):
        return
    if (not m['act2'] and not m['alter'] and m['pivot'] not in ('也不是','也不对')
            or not m['last'].startswith(m['act']) and m['three']!=m['one']):
        return
    if not agree(plans,*m.span('one'),OUT,.66):
        return
    if not agree(plans,*m.span('three'),NEW,.60) and not (m['one']==m['three'] and m['confirm']):
        return
    if not m['act2'] and m['one'][-1]!=m['two'][-1]:
        return
    if not m['act2'] and m['one'][-1]!=m['three'][-1]:
        return
    return head+('直接' if m['confirm']=='直接' else '')+m['act']+m['three']+tail, 'replacedTwice'


def switch_attribute(text, plans):
    """Reuse the original head noun when the correction says 'that one'."""
    m = re.fullmatch(r'(?P<head>[^，。！？]{0,19})(?P<verb>穿|选|买|用|拿|借|带|放|戴|挑|拣|取)'
                     r'(?P<a>[一-鿿]{1,4}色)的(?P<obj>[一-鿿]{2,6})[，,]'+ADMIT+
                     r'[，,](?P=verb)(?P<b>[一-鿿]{1,4}色)的(?:那|这)(?:个|件|条|双|顶|套|本|张|只|辆)'
                     r'(?P<rest>[，。,！].*)?',text)
    if (not m or not pair(plans,(DIRECT, REPEAT),.9,.58) or m['a']==m['b'] or
            any(q.search(m['head']+m['obj']+(m['rest'] or '')) for q in (RISKY, tr.NEG, REJECT))):
        return
    if not agree(plans,*m.span('a'),OUT,.8) or not agree(plans,*m.span('b'),NEW,.8):
        return
    if not all(re.fullmatch('[深浅淡粉暗亮米橙桔紫黑灰红黄绿白蓝青棕咖啡金银大藏玫瑰湖天宝枣墨]+色',m[s]) for s in ('a','b')):
        return
    return text[:m.start('a')]+m['b']+'的'+m['obj']+(m['rest']or ''),'retainedNoun'


def explained_quantity(text, plans):
    """A corrected amount followed by a reason referring to the old amount."""
    m = re.fullmatch(r'(?P<head>[^，。；！？]{2,20})(?P<x>'+N+r')(?P<u>'+UNIT+r')[，,]' + HESITATE +
                     r'(?:应该是|得是|应当是|其实是|准确说是)(?P<y>'+N+r')(?P=u)[，,](?P=x)(?P=u)'
                     r'(?:不够|太少|太多|不行|放不下|不合适|装不下|用不完)(?:用|了|的|吧|啊|啦)?[。！]?',text)
    if (not m or m['x']==m['y'] or RISKY.search(m['head']) or MEASURE.search(m['head'])
            or not pair(plans,(DIRECT, REPEAT, IMPLICIT),.7,.75)):
        return
    if not agree(plans,m.start('x'),m.end('u'),OUT) or not agree(plans,m.start('y'),m.end('y')+len(m['u']),NEW):
        return
    return m['head']+text[m.start('y'):],'quantityWithReason'


def swap_item(text, plans):
    """Keep the other object and any final confirmation word for word."""
    m=re.fullmatch(r'(?P<head>[^，。！？；]{1,12}?(?:带|拿|找|买|放|选|取|打包|用|领|借))(?P<first>[一-鿿]{2,6})(?P<join>和|跟|还有)'
                   r'(?P<old>[一-鿿]{2,6})[，,]' + HESITATE + r'(?P=old)(?:不要|换掉|不要了|算了)[，,]'
                   r'(?:改成|换成|换为|改为)(?P<new>[一-鿿]{2,6})[，,](?P<rest>(?P=first)(?:还是|照样|仍然|照旧|还得)(?:要|拿|借|放|带|取|用)(?:的|着|上)?[。！]?)',text)
    if not m or not pair(plans,(DIRECT,MULTIPLE),.90,.62):
        return
    parts = [m[k]for k in ('first','old','new')]
    if (len(set(parts))<3 or any(tr.NEG.search(t) or tr.PRONOUN.search(t) or MEASURE.search(t) or RISKY.search(t)
            for t in parts) or any(t in u for t in parts for u in parts if t!=u)):
        return
    if not agree(plans,*m.span('old'),OUT,.5) or not agree(plans,*m.span('new'),NEW,.9):
        return
    return text[:m.start('old')]+text[m.start('new'):],'oneOfTwo'


def correction_after_check(text,plans):
    """Restart the same action after reading a new value from the source."""
    m = re.fullmatch(r'(?P<head>[^，。！？；]{2,25}?)(?P<op>调到|放到|摆到|调成|改成|写成|换成|拿到|选成|带到|恢复成|做成)'
                     r'(?P<old>[一-鿿]{2,6})[，,]'+ADMIT+r'[，,](?P<op2>调成|调到|放到|摆到|改成|写成|换成|拿到|选成|带到|恢复成|做成)'
                     r'(?P<new>[一-鿿]{2,6}?)(?P<tail>(?:吧|啊|就好|就行|了)?(?:[，。！].*)?)', text)
    if not m or m['old']==m['new'] or m['op'][0]!=m['op2'][0] or not pair(plans,(DIRECT,REPEAT),.9,.5):
        return
    if (MEASURE.search(text) or tr.NEG.search(m['head']+m['old']+m['new'])
            or RISKY.search(m['old']+m['new']) or REJECT.search(m['tail'])):
        return
    if not agree(plans,*m.span('old'),OUT,.85) or not agree(plans,*m.span('new'),NEW,.85):
        return
    return m['head']+text[m.start('op2'):], 'sameVerb'


def review(editor, text, result):
    if not isinstance(text,str) or not 6 <= len(text) <= 480:
        return result
    from textguard19 import NO_EDIT
    if RECORD.search(text) or NO_EDIT.search(text):
        return keep(text) if text != result[0] else result
    checked = cleanup(text,result)
    if checked[0] != text:
        # Keep the final rescheduling verb if the older head preserved
        # the initial verb while already changing the selected time.
        y,meta=checked
        if meta.get('projection_reason') and re.search('改到|换到|挪到',text) and len(text)<=94:
            import restatement19
            newer=restatement19.with_reason(text,(tr.predict(editor,text), dialogrule19.predict(editor,text)))
            if (newer and re.fullmatch(r'.{1,28}(?:改到|换到|挪到).{2,32}',newer[0])
                    and re.sub('放到|定在|放在|约在|改到|改在|排到|换到|挪到','',y)
                    == re.sub('改到|改在|换到|挪到','',newer[0])):
                return newer[0], dict(meta,finalVerb=1)
        return checked
    if (len(text)>94 or any(x.search(text) for x in (STOP, UNCERTAIN, SAID, respect19.EXACT,
            literalspan19.EXACT, tr.FORBID)) or reported19.retain(text) or downstream19.hold(text)
            or result[1].get('verbatim') or result[1].get('reportedSpeech') or result[1].get('disputedIntent')
            or any(v and 'fallback' in k.lower() for k,v in result[1].items())):
        return checked
    import restatement19
    exact=restatement19.fragment(text)
    if exact and original(text,exact[0]):
        return exact[0],dict(explicitRevision=1,spontaneous=1,planType=exact[1],fragmentRestart=1)
    if not (REJECT.search(text) or re.search('改到|我刚查|我查了|我刚看|我看了|点[一二三四五六七八九十0-9]{1,3}点钟|之间|呃|啊，|嗯，|[不哎诶]行|换成|改到|算了|[是了]吧|最终|，错了|说多了',text)):
        return checked
    local = repeated_measure(text)
    if local and original(text,local[0]):
        return local[0],dict(explicitRevision=1,spontaneous=1,planType=local[1],boundRepeated=1)
    if not all(k in editor.heads.text for k in ('turn','dialog')):
        return checked
    # One planner cannot overrule the other on a role, correction or count.
    plans = (tr.predict(editor,text), dialogrule19.predict(editor,text))
    proposal=restatement19.propose(text,plans)
    if proposal and original(text,proposal[0]):
        return proposal[0],dict(explicitRevision=1,spontaneous=1,planType=proposal[1],restatement=1)
    for operation in (tail_slip, named_total, overt, explained_quantity, switch_attribute, swap_item,
                      withdrawal, correction_after_check, alternatives, simple, refine, implicit):
        output = operation(text, plans)
        if not output:
            continue
        y, kind = output
        if not original(text, y):
            continue
        if (any(c in text for c in ('？','?')) and
                not (kind in ('interruptedNoun','pointedSlot') and
                     text.count('？')+text.count('?')==1 and
                     re.search(r'[，,][^，,。]{2,11}[？?]$',text) and
                     y.endswith(re.split('[，,]',text)[-1]))):
            continue
        updated = tr.result(y, min(plans,key=lambda p:p.score), kind, dualPlan=1, dialogPlan=1)
        return cleanup(text,updated) if kind!='lateApology' else updated
    return checked



