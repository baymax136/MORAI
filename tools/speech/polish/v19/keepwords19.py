"""Preview only. Derive a repair from repeated argument spans.

A planned deletion is never taken on trust. These paths additionally
require a repeated predicate, a local disavowal or an identical value
with an explicit clarification. Preserve explanations and polarity.
"""
import re
from turnrules19 import (DIRECT,IMPLICIT,REPEAT,OUT,CUE,NEW,KEEP,NEG,AMOUNT,
                         DIGIT,MOMENT,FILL,PRONOUN,safe,result,tight,held)
from audio18 import clean

WATCH=re.compile(r'并不是|不是说|没说|别说|他说|她说|你说|刚才说|之前说|先前|说的是|说过|口头|讨论|是不是|现在还|'
                 r'如果|比如|或是|或者|各自|分别|其实|两次|假如|想想|看情况|要不|两个人|本来是|前一个|另外|那一个|'
                 r'恐怕|第[一二]|上次|上回|这个月|上周|不是不|一边.{1,9}一边|还不确定|好像|可能|猜|是否|例子|'
                 r'现金|金额|补偿金|钱|价格|报价|合同|薪资|报销|发票|贷款|欠|剂量|姓名|工号|泄漏|密码|命令|'
                 r'撤回|改不改|当时|没改|投票|出价|卖|转给|收件人|不考虑|不过|等答复|另有|都要保留|万一|'
                 r'这句话|指令|当作|他人|承诺|保证|转述|[？?！!《》“”\r\n]')

def transfer(text,p):
    """The same action, taken over by a different person. Keep the reason."""
    if p.mode!=DIRECT or p.minimum<.78 or p.score<.95:return
    m=re.fullmatch(r'(?P<time>'+MOMENT.pattern+r')?(?:麻烦|拜托|请)?(?P<who>你|您)(?P<action>(?:去|来)?(?:接|送|拿|带|取|收|买|做|准备|安排|帮忙|打扫|打包|买好|负责)[一-鿿]{1,7})'
                   r'[，。]'+FILL+r'(?:不对|不|不是|我说错了|我忘了|等一下)，(?P<reason>(?P=who)[一-鿿]{2,11})，'
                   r'(?P<take>我(?:自己|亲自|来|自己来)?(?P=action))，(?P<stop>(?P=who)(?:就|还是)?(?:别|不用|不必|不要)(?:再|辛苦|特意)?(?:去|来|跑|跑一趟|过去|过来|忙|管)了?吧?)。?',text)
    if not m:return
    a=m['action'];reason=m['reason'][1:]
    if (NEG.search(a) or PRONOUN.search(a+reason) or AMOUNT.search(a+reason) or
            not re.search('上班|值班|加班|[早晚夜白]班|没空|出差|不在|有事|不舒服|不方便|赶时间|太累|要忙|有课|没时间|有会|太忙|很忙|太远',reason)):return
    if re.search('只有|也能|可以|还要|记得|一起|都|因为|让|帮我|替|是不是|已经|答应|回头|直接|不能不|其实|顺便',reason):return
    if not (tight(p,m.start('action'),m.end('action'),OUT) and tight(p,m.start('reason'),m.end('reason'),NEW)):return
    y=(m['time']or'')+m['take']+'，'+m['reason']+'，'+text[m.start('stop'):]
    return result(y,p,'takeover',reasonKept=1)


def timed_object(text,p):
    """Carry the unique object of 把 forward to an identical postponed verb."""
    if p.mode!=DIRECT or p.minimum<.57 or p.score<.94:return
    pat=(r'(?P<wait>等到?|在)(?P<who>他|她|你|我|我们|他们|咱们|妈妈|爸爸|孩子)?(?P<act>[一-鿿]{2,4})'
         r'(?:以前|之前)把(?P<obj>[一-鿿]{2,5})(?P<v>喝|吃|收|拿|买|洗|带|取|剪|搬|做|看|读|听|开|还|换|打包|准备|整理)(?:了|完|掉|完了)?[，。]'
         r'(?P<cue>'+FILL+r'我(?:说|讲|记|弄)(?:反|错)了?，)'
         r'(?P<next>(?P=wait)(?P=who)(?P<event>[一-鿿]{2,4})(?:以后|之后)再(?P=v))(?P<rest>[，。].*)')
    m=re.fullmatch(pat,text)
    if not m or not m['who']or not safe(m['obj']) or not safe(m['act']) or not safe(m['event']):return
    if AMOUNT.search(text)or PRONOUN.search(m['obj']+m['event']+m['act']) or not tight(p,m.start('next'),m.end('next'),NEW):return
    if not tight(p,m.start('obj'),m.end('v'),OUT) or m['obj']in m['rest']or m['v']in m['obj']:return
    if re.search('好|掉|走|完|光|去|过来|干净|进去|进来|出来|带着|带上|给|移|用|让|关|着|只|所有|全|那[个张只]|先',m['obj']):return
    if re.search('不|别|拒绝|改成|先看|也要|还要|另外|万一|不要|原来|也可以|但是|仍然|应该|得先|还是|才|本来|想了',m['rest']):return
    return result(m['next']+m['obj']+m['rest'],p,'timedObject',movedComplement=1)


def qualification(text,p):
    """A bare amount is immediately named, using exactly the same amount.

    Keep any period and the explicit first-person qualifier, and never
    infer a unit or an amount. Refuse second numbers and other speakers.
    """
    if p.mode!=DIRECT or p.minimum<.65 or p.score<.96:return
    m=re.fullmatch(r'(?P<period>(?:(?:一|每|一个|每个)(?:天|周|月|人|次|份|组|个|场|小时)|每天|每次|每人|每份)，)?'
                  r'(?P<num>'+DIGIT+r'{2,5})[，。]'+FILL+r'不是[，]?我(?:指的|说的|指)是'
                  r'(?P<name>[一-鿿]{2,7})(?P=num)(?P<ending>[。]?)',text)
    if not m or not re.fullmatch('[一二两三四五六七八九十0-9]+',m['num']):return
    if not re.search('十|[0-9]',m['num']) or re.search('[点几不行的还又也只就各给他她您我你欠]|'+DIGIT,m['name']):return
    if not safe(m['name']) or not re.search('(?:补贴|补助|餐补|车补|数量|份数|长度|人数|名额|件数|时长|学分|分钟数|椅子|工位|位置|座位|座位数|页数|尺寸|库存|场次|会员数|车位|班级|人次|个数|台数|天数|得分|总分)$',m['name']):return
    if not (tight(p,m.start('num'),m.end('num'),OUT)and tight(p,m.start('name'),m.start('name')+2,NEW)):return
    if m['period']and m['name'].endswith(('数','量','次')):return
    return result((m['period']or'')+text[text.index('我',m.end('num')):],p,'qualifiedAmount')


def broken_modal(text,p):
    """An unfinished modal retracted before an explanation and a new time."""
    if p.mode!=DIRECT or p.minimum<.48 or p.score<.93:return
    m=re.fullmatch(r'(?P<topic>[一-鿿]{3,13})(?P<old>必须|应该|一定要|要|需要)(?:曾经?|已经|曾经要|将要|之前|过去|原先)'
                   r'[，。]'+FILL+r'不对，(?P<reply>我(?:认为|觉得|想)[一-鿿]{1,14}(?:有问题|有毛病|不对劲|不太对|不准确|不太好|不合理|不通|有误|错了)，'
                   r'[一-鿿]{1,14}(?:现在|目前|当前)[一-鿿]{0,7}(?:正在|在)[一-鿿]{2,9}。?)',text)
    if not m or not tight(p,m.start('old'),m.end('old')+1,OUT,.65):return
    if not tight(p,m.start('reply'),m.start('reply')+2,NEW,.50):return
    if not re.search('应该|需要|必须|要求|要的',m['reply']):return
    if NEG.search(m['topic'])or AMOUNT.search(text) or m['topic'].endswith(('都','是','的','在','让','给','这','那','不')):return
    if not any(m['topic'][i:i+2]in m['reply'].split('，')[-1]for i in range(len(m['topic'])-1)):return
    return result(m['topic']+'，'+m['reply'],p,'unfinishedModal',reasonKept=1)


def restart(text,initial,plan):
    if initial[0]!=text or WATCH.search(text) or plan.mode!=DIRECT:return
    for rule in (transfer,timed_object,qualification,broken_modal):
        if (out:=rule(text,plan)):return out

