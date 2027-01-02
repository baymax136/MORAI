"""Resolve chains of corrections in a single predicate slot. No inferred values."""
import re
from engine import STRONG,NOT,PROTECT,REPEAT,END
from polish import COLOR
from stitch import EXCLAIM

CUE8=re.compile('不对不对|(?:抱歉|啊|呃|嗯)?(?:不对|我?说错了)|口误|[噢哦啊]不|不不不|我是说|更正一下|我想说的是|改口')
UNSAFE=re.compile('不要|不能|别|保留原|不许|不想|不让|不应该|不可以|没有|否认|不准|并非|不是|没有|没要|禁止|拒绝|如果|要是|或者|否则|可能|还是|也不|除非|原样|逐字|意思是|字面|字词|错字|这句话|是否|对不对|不正确|不对劲|不对称|不对吗|不对吧|不对的|不对呀|不对啊|不合适|不行|错误|不能|对了|不该|原文|不要改|也对|重复|假设|比如说|各自')
SECRET=re.compile('银行卡|账户|合同|验证码|密码|账号|金额|交易|价格|报价|发票|收款|身份证|银行卡|手机号码|电话号码|授权|令牌|端口|版本|密码|密钥|订单|下单|地址|门牌|余额|退款|邮件|转给|删除|执行|付款|转账')
GROUPS=[
 '设置为 设为 设成 调成 调到 调为 调整成 调整到 调整为 改为 改成 换成 换为 选 选择 用 改用',
 '安放在 放在 放到 放回 移到 挪到 搬到 摆在 搬去',
 '定在 订在 约在 改到 挪到 安排在 放到 约到 调到 改成',
 '经过 去 前往 到 走 先去', '乘坐 坐 改坐 搭 换乘',
 '找 改找 问 问问 请 联系 先问','拿 拿上 带 带上 取 拿走',
 '想要 想喝 要 喝 点 选 换成 改成 吃 订 买', '是', '为'
]
VERBS=sorted({v for group in GROUPS for v in group.split()},key=len,reverse=True)
VERB=re.compile('|'.join(VERBS))
NUM=r'(?:\d{1,4}|[零一二三四五六七八九十两百千]{1,7})'
QUANTITY=re.compile('('+NUM+')(毫秒|秒钟?|分钟|小时|次|人|位|份|张|台|支|页|米|天|%|％)')
DATE=re.compile(r'(?:(?:下|本|这)?(?:周|星期)[一二三四五六日天]|(?:今|明|后)天|(?:今天|明天|后天)?(?:早上|上午|清晨|下午|晚上|中午))?(?:'+NUM+'点(?:半|'+NUM+'分)?)?')
STOP=re.compile(r'[！？：；\n]')
TERMINAL=re.compile(r'吧|啊|呀|就行|就可以|然后|同时|其他|再去|之后|过去|过来|见面')
FILL=re.compile(r'^(?:呃+|嗯+那个|额+就是|呃+就是|嗯+就是|呃+那个|额+那个)$')
STUTTER=set('我他她你咱这那就但然因所如把在有是能从它你们可要到还很')
DOUBLE=re.compile('谢谢|看看|想想|慢慢|好好|非常非常|刚刚|走走|聊聊|人人|天天|常常|偶尔|一定一定|真的真的|再见再见|小心小心|注意注意|等等|不要不要|可以可以|太太|知道知道')


def compatible(u,v):
    return u==v or any(u in g.split() and v in g.split() for g in GROUPS)


def category(s):
    if re.fullmatch(COLOR,s):
        return 'color'
    q=QUANTITY.fullmatch(s)
    if q:
        return 'amount:'+q[2]
    if s and DATE.fullmatch(s):
        return 'date'
    if not PROTECT.search(s) and not NOT.search(s) and re.fullmatch('[一-鿿]{1,7}',s):
        return 'name'
    return None


def slot(words,marks,gaps,confidence):
    """Return disjoint lexical ranges. Across a changed predicate retain the last verb."""
    s=''.join(words)
    offsets=[0]
    for w in words:
        offsets.append(offsets[-1]+len(w))
    ids={offset:i for i,offset in enumerate(offsets)}
    used=0
    for cue in CUE8.finditer(s):
        at=ids.get(cue.start())
        if at is None or at<=used:
            continue
        # Find a predicate to the left. Don't swallow an argument in an earlier clause.
        l=at
        while l>used and at-l<14 and (l==at or not marks[l-1]):
            l-=1
        found=list(VERB.finditer(s,offsets[l],cue.start()))
        if not found:
            continue
        first=found[-1]
        old=s[first.end():cue.start()]
        cat=category(old)
        if not cat or first.end() not in ids or first.start() not in ids or SECRET.search(old):
            continue
        start=ids[first.start()]
        begin=ids[first.end()]
        pos=cue.end()
        last=first[0]
        ok=False
        count=0
        while count<4:
            count+=1
            if s.startswith('应该是',pos):
                pos+=3
            where=pos
            verb=VERB.match(s,pos)
            if verb:
                if not compatible(first[0],verb[0]):
                    break
                last=verb[0]
                pos=verb.end()
            elif last!=first[0]:
                break
            if pos not in ids or where not in ids:
                break
            value=ids[pos]
            j=value
            while j<len(words) and j-value<=10:
                if j>value and (marks[j-1] or CUE8.match(s,offsets[j]) or TERMINAL.match(s,offsets[j])):
                    break
                j+=1
            # Some turns add an explanation after the final value. Only consume
            # the recognized value type. No substitutions of individual digits.
            new=s[pos:offsets[j]]
            if cat.startswith('amount:') and (q:=QUANTITY.match(new)):
                new=q[0]
            if cat=='color' and (col:=re.match(COLOR,new)):
                new=col[0]
            if j==value or category(new)!=cat or SECRET.search(new) or STRONG.search(new):
                break
            if first[0] in ('是','为') and (not verb or len(old)>4 or not marks[at-1]):
                break
            if cat=='name' and (not verb or len(old)<2 or new.startswith(('要','是','可能','就','那','他','她','你','我','另外'))):
                break
            follow=CUE8.match(s,offsets[j])
            if follow:
                pos=follow.end()
                continue
            before=s[max(0,offsets[start]-10):offsets[start]]
            context=s[offsets[start]:offsets[min(len(words),j+6)]]
            if (UNSAFE.search(before+CUE8.sub(' ',context)) or SECRET.search(before+context) or STRONG.search(before+context)
                    or NOT.search(before[-3:]) or REPEAT.search(s) or
                    any(STOP.search(x) for x in marks[start:j]) or
                    any(v is not None and v>=2800 for v in gaps[start+1:j])):
                break
            a,b=(begin,value) if first[0]==last else (start,ids[where])
            # Bare values and unpunctuated corrections require model support.
            if (cat=='name' and (not marks[at-1] or not marks[ids[cue.end()]-1])
                    or not marks[at-1] and not marks[ids[cue.end()]-1]):
                if confidence(a,b)<.73:
                    break
            ok=True
            break
        if ok:
            used=j
            yield a,b


def hesitation(w,m,g,a,b,p,support):
    if b>=len(w) or b<=a or p<.48 or support[a:b,1].mean()<.54:
        return False
    lead=''.join(w[a:b])
    rest=''.join(w[b:])
    here=''.join(w[max(0,a-10):min(b+7,len(w))])
    if (REPEAT.search(here) or STRONG.search(lead) or PROTECT.search(lead) or EXCLAIM.fullmatch(lead) or
        re.search('回答|原话|就叫|保留|不改|输入的是|叫作|拟声|语气词|的意思|这个字|这个词',here) or
        any(STOP.search(x) for x in m[a:b]) or any(v is not None and v>=2800 for v in g[a+1:b+1])):
        return False
    if FILL.fullmatch(lead):
        return len(rest)>=3 and p>.80
    stem=re.sub('(?:呃+|嗯+|额+|啊+)?(?:那个|就是|怎么说呢)?$','',lead)
    if not stem or len(rest)<=len(stem) or EXCLAIM.fullmatch(stem) or DOUBLE.search(lead+rest[:len(stem)]):
        return False
    if re.search(r'的意思|的原因|的理由|可就|都要|也要|也得|谁知道|取决于|要看',rest[len(stem):len(stem)+4]):
        return False
    if stem.endswith(('他','她','我','你','它','们')) and rest[len(stem):].startswith('的'):
        return False
    if len(set(stem))==1 and stem[0] in STUTTER and rest[0]==stem[0]:
        return len(stem)<=3 and len(rest)>=3 and not m[b] and not END.search(m[b-1])
    if len(stem)>=2 and rest.startswith(stem) and stem!=lead:
        return not m[b+len(stem)-1] and not NOT.search(stem)
    if stem!=lead and len(stem)>=4 and stem[-1] in '的了来去在这有是就和' and rest.startswith(stem[:-1]):
        return not NOT.search(stem) and p>.83 and (m[b-1] or (g[b] or 0)>=150)
    return False
