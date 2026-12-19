"""Rebuild shared clauses only at a supported pair of predicate boundaries."""
import re
from collections import Counter
from audio18 import clean
from cadence19 import RESULT
from clauses19 import WHY,HISTORY,MODIFIERS
from settle19 import REASON,BLOCK_REASON
from discourse19 import SEATS

SEP=r'[，,。；;！! ]+'
FILL='啊呀嗯呃哦诶哎哟噢唉欸唔哈'
CUE=r'(?:['+FILL+']+(?:'+SEP+r')?)?(?:不对|不|算了|我说错了|说反了|我说反了|等一下|换一下)'
CANCEL=re.compile(SEP+CUE+'$')
CHAIN=re.compile(r'或者|也可以|先别|另一个|算了吧|等一?等|等等|也要|换个|两个都|可能|不一定|只有|又不对|也不行|谁|也行|确认一下|能否|对不对|先不|假如|万一|[?？:：]')
SAFE_UNIT=r'[一二三四五六七八九十百千两\d]{1,4}([包杯张箱盒份碗条台个件瓶套把支本双位])'
TOTAL=re.compile(r'(打包|准备|打印|订|预订|买|带|拿|留|来|取|点|要|做|泡|放|加|装)?'+SAFE_UNIT)
CURRENT=re.compile(r'^(?:最后|最终)(?:就|定|要)?(一共|总共)?$')
INTENSITY=re.compile(r'(?:要|需要|打算|想|准备|得)$')
IMPLIED=re.compile(r'需要|还是得|那就得|只好|还是|那就|得|就要|要')
ORIENT=r'(?:横|竖|斜|平|倒|反|立|侧|正|折|卷)着'
SWAP=re.compile(r'(?:我|你|他|她|咱们|我们)?(?:说|讲|弄|记|搞|写|念)反了?|顺序(?:搞|弄|记|说|讲)?反了?')
ATTR=r'(?:左|右|前|后|南|北|西|东|上|下|内|外|正|背)(?:边|面|侧|头|排)的'
PAIRED=r'(?:打开|关上|开着|关着|开|关|放下|拉开|拉上|收起|升起|打开了|关上了|空着|有人|亮着|灭着|亮|暗)'


def clauses(s):
    return [z for v in re.split(SEP,s) if (z:=v.lstrip(FILL))]


def shared(left,old,move,link,new,tail):
    """Retain a noun when a replacement has repeated the attributive particle."""
    if (not left or not re.fullmatch('的(?:位子|座位|位置|房间|床位|铺位|桌子|票)',move)
            or not re.fullmatch(SEATS,old) or not re.fullmatch(SEATS+'的',new)
            or old==new[:-1] or not re.fullmatch(SEP+CUE+SEP,link)
            or not re.search(r'(?:订|坐|留|选|买|换|找|定|挑|要|预约)$',left)):
        return
    if tail and not re.match(SEP,tail):
        return
    return left+new+move[1:]+tail


def tally(left,old,move,link,new,tail):
    """A final total wins only with an unchanged verb, object and classifier."""
    a,b=TOTAL.fullmatch(old),TOTAL.fullmatch(new)
    if (not a or not b or a.groups()!=b.groups() or not re.fullmatch(r'[一-鿿]{1,6}',move)
            or re.search('的|再|也|和|加|还有|他|她|你|我|还|然后|同|要|去|没|不|别|[一二三四五六七八九十两]',move)):
        return
    seq=clauses(link)
    if len(seq)!=4 or not re.fullmatch(CUE,seq[0]) or not (c:=TOTAL.fullmatch(seq[1].rstrip(FILL))):
        return
    if c[2]!=a[2] or c[1] not in (None,a[1]) or not (finish:=CURRENT.fullmatch(seq[3])):
        return
    if not RESULT.fullmatch(seq[2]) or re.search('不|没|别|改|换|又要|我|他|她|你',seq[2]):
        return
    if not re.match(r'(?:[了吧啊]|[，,。；;!！]|$)',tail) or TOTAL.search(tail) or a[2] in left:
        return
    return seq[2]+'，'+left+(finish[1] or '')+new+move+tail


def parallel(old,new,link):
    """Copy a shared subject only if both states are explicitly interchanged."""
    if not SWAP.fullmatch(''.join(clauses(link))):
        return
    pattern='('+ATTR+')([一-鿿]{1,5})('+PAIRED+')'+SEP+'('+ATTR+r')\2('+PAIRED+')'
    a=re.fullmatch(pattern,old)
    if not a or a[3]==a[5] or a[1]==a[4] or re.search('不|别|没|还|人|谁|我|他|她|都',a[2]):
        return
    if clean(new)==a[1]+a[5]+a[4]+a[3]:
        return a[1]+a[2]+a[5]+'，'+a[4]+a[2]+a[3]


def reverse(left,old,move,link,new):
    """When a whole timing constraint is explicitly withdrawn, do not retain it."""
    if (move or not re.fullmatch(r'等[一-鿿]{1,6}(?:了|后|以后|之后|好)',left)
            or re.search('不|没|要|别|必须|只有|可能|先|等我|等你|等他|等她',left)):
        return
    if not SWAP.fullmatch(re.sub('^(?:对不起|不好意思|抱歉)','', ''.join(clauses(link)))):
        return
    head=re.fullmatch(r'再([加入拿放用取吃喝倒煮炒洗带装切送])([一-鿿]{1,5})',old)
    if not head or not re.fullmatch(head[2]+r'(?:要|得|应该|需要)?趁[一-鿿]{1,5}'+head[1],new):
        return
    if re.search('也|不|没|别|先|再|又|同时|我|你|他|她|或者|一样',new):
        return
    return new


def explanation(left,old,move,link,new,tail):
    """Keep the reason separate from the place, condition and action it modifies."""
    cue=CANCEL.search(old)
    if cue and re.fullmatch(SEP+'(?:'+IMPLIED.pattern+')',link):
        old=old[:cue.start()].rstrip(FILL)
        why=move.strip('，,。;；!！ ')
        modal=clauses(link)[-1]
        if not 3<=len(why)<=12 or BLOCK_REASON.search(why) or not re.match(SEP,move):
            return
        if re.search(r'不|没|别|先|后再|已经|明天|以后|马上|[，,。;；]',why+old+new):
            return
        if (re.fullmatch(r'(?:要是|如果)[一-鿿]{1,8}就',left) and old.startswith('在') and new.startswith('在')
                and modal=='还是' and WHY.search(why)):
            for pred in ('集合','见面','开会','碰头','碰面','等候','见','上车','下车','出发','吃饭','落脚'):
                if old.endswith(pred) and new.endswith(pred) and old[1:-len(pred)] and why.startswith(old[1:-len(pred)]):
                    return left[:-1]+'，'+modal+new+'，'+why+tail
        if (re.fullmatch('[一-鿿]{1,7}',left) and not re.search('我|你|她|他|不|没|先|别|已经|要|得|可能',left)
                and re.fullmatch(r'[一-鿿]{1,5}(?:往|朝)[内外左右里前后](?:开|关)',why) and
                re.fullmatch(r'(放|摆|挂|贴|移)在[一-鿿]{1,5}(?:边|面|侧)',old) and
                re.fullmatch(old[0]+r'在?[一-鿿]{1,5}(?:边|面|侧)',new)):
            return why+'，'+left+modal+new+tail
    if re.fullmatch(SEP+'还是',link) and re.fullmatch(SEP+CUE+SEP+r'[一-鿿]{3,11}',move):
        why=clauses(move)[-1]
        if not REASON.search(why) or BLOCK_REASON.search(why) or not re.search('杯|壶|碗|份|瓶|盒|包|个|盘',left[-2:]):
            return
        for pattern in MODIFIERS:
            s,t=[re.fullmatch('(?:'+pattern+r')([一-鿿]{1,5})',v) for v in (old,new)]
            if s and t and s[1]==t[1] and tail.startswith('吧') and not re.search('也|不|之前|之后|先|另|没|已经|再|给他',old+new+left):
                return left+new+'吧，'+why+tail[1:]


def complete(text,at,prob,bound):
    if not (prob>=.64 and bound>-.32) or CHAIN.search(text):
        return
    p,e,q,u,v=at
    if not 0<=p<e<=q<u<v<=len(text) or e-p>38 or v-u>28:
        return
    left,old,move,link,new,tail=text[:p],text[p:e],text[e:q],text[q:u],text[u:v],text[v:]
    if re.search(r'(?:[，,。；;]|^)(?:不对|不是[，,。;；]|等等|算了|最后定|最终|我说|还是换|改成|再改|又改)',tail):
        return
    if not move and not left and (value:=parallel(old,new,link)):
        result=value+tail
    elif value:=reverse(left,old,move,link,new):
        result=value+tail
    elif prob>=.75:
        result=None
        for rule in (shared,tally,explanation):
            result=rule(left,old,move,link,new,tail)
            if result:
                break
    else:
        return
    if result and not Counter(clean(result))-Counter(clean(text)):
        return result
