"""Explicit repairs with a repeated slot or a concrete reason.

Require either literal repetition of a withdrawn fragment, both span
planners, or a concrete contradiction of the obsolete choice. Preserve
the tail, including other people's actions and the reason for a change.
"""
import re
from turnspan19 import DIRECT, REPEAT, IMPLICIT, OUT, NEW
from argument19 import FORK, NEG, NUMBER, PAUSE, END

OPEN=r'(?:^|[，,。])'
NAME=r'[一-鿿]{2,6}'
ASIDE=r'(?:啊|呃|嗯|哦|哎)?'
HISTORY=re.compile(r'你刚|他刚|她刚|之间|她觉得|他觉得|您觉得|有人|一个是|另一个|两个都|分别|同时|先后|原来|昨天说|我记得|'
                   r'没准|说不准|没说错|没记错|之前|以前|向来|不一定|待定|未定|还没确定|不确定|分开|两个都|'
                   r'还得看|到底|有没有|取决于|候选|要等|看看再|还没想好|难说|保留|不要|替代方案|以防|我听说|'
                   r'批准|命令|联系|通知|解锁|接送|预订|寄[到出]|上车|下车|去世|出院|受伤|学校名|人名|镇|省|县|市|'
                   r'出发|车票|调度|表态|名字|签字|价[钱格]|报价|工资|财务|费用|订购|账|收款|元钱|差价|售价|原价|预算|现金|利率|余额|运费|发货')
PLACE=re.compile(r'地址|地名|邮编|公寓|街|路口|号楼|门口|单元|小区|宾馆|景区|站台|楼层|大厦|街道|站点|城|镇|村|地点|地铁站|号线')
OPERATOR=re.compile(r'是|叫|不要|不行|改成|换成|不对|其实|应该|你看|要是|别|误会|再|的话|写作|称|得|没有|想|我要|不是|用错|自己')
TITLE=re.compile(r'师傅|老师|同学|经理|教授|校长|主任|老板|领导|先生|女士|小姐|同事|负责人|队长|班长|顾客|([老小阿][一-鿿])$')
HARD=re.compile(r'人事|岗位|入职|确认|接待|部门|老板|决定|值班|报名|账单|代办|签|决定|急救|健康|生病|考核|开除|物资|工资|财务|证书|证件|取件|地址|号码|上报|收款|还款|收件')
NOISE=re.compile(r'[A-Za-z0-9_]|发给|说成|我说他|怎么办|当时|记录|名单|相关方|讲的是|他讲|她讲|是吗|不同意|含义|这两[个字种]|对不对|行不行')

def donor(text,ev):
    # Copy an untouched object from the middle of a retracted modifier.
    m=re.fullmatch(r'(?P<head>[^，。！？]{1,20}?)(?P<old>'+NAME+r')(?P<body>的[一-鿿]{2,7})[，,。]'+PAUSE+
                   r'不是(?P=old)[，,](?:而)?是(?P<new>'+NAME+r')(?P<tail>(?:[，,。！].*)?)',text)
    if (m and not (OPERATOR.search(m['old']+m['new']) or NEG.search(m['head']+m['body'])
             or NUMBER.search(m['old']+m['new']) or TITLE.search(m['old']) or TITLE.search(m['new']))
             and m['old'][-1]==m['new'][-1] and m['old']!=m['new'] and '的' not in m['new']
             and text.count(m['old'])==2 and ev.paired((DIRECT,REPEAT),.87,.46)
             and ev.agrees(*m.span('new'),NEW)):
        return m['head']+m['new']+m['body']+m['tail'],'repeatedModifier'


def orientation(text,ev):
    m=re.fullmatch(r'(?P<head>[^，。！？]{1,20}?)(?P<side>左|右|上|下|前|后|东|西|南|北)(?P<unit>面|边|侧|排)'
                   r'(?P<count>[一两二三四五六七八九十]{1,2}(?:个|张|排|件|只|台|位|份|组))'
                   r'(?P<body>[一-鿿]{2,9})[，,。]'+PAUSE+
                   r'(?:位置|方位|方向|顺序|地方|我)?说反了?[，,]'
                   r'(?P<new>[左右上下前后东西南北])(?P=unit)(?P=count)(?P<tail>(?:[，,。！].*)?)',text)
    if not m or NEG.search(m['head']+m['body']) or PLACE.search(text):return
    opposite=dict(zip('左右上下前后东西南北','右左下上后前西东北南'))
    if (opposite[m['side']]==m['new'] and m['new'] not in m['body'] and not NUMBER.search(m['body'])
            and ev.paired() and ev.agrees(*m.span('side'),OUT) and ev.agrees(*m.span('new'),NEW)):
        a,b=m.span('side')
        return text[:a]+m['new']+text[b:m.end('body')]+m['tail'],'retainedPosition'


def negate(text,ev):
    # A full restatement must repeat both the actor and the action.
    lead=r'(?:咱们|我们|我)(?:这次|今天|明天|下次|下周|本周|今早|本来|这个|晚上|上午|下午)?'
    m=re.fullmatch(r'那?(?P<who>'+lead+r')(?:就|先|还是)?不(?P<act>[一-鿿]{1,5}?)了?[啊哈吧]?[，,。]'+PAUSE+
                   r'(?:不|不对|说错了|不对不对|错了|不是)[，,](?P<new>(?P=who)(?:还是|就|先)(?P=act)(?:吧|好了|了|啊|好了吧))'
                   r'(?P<tail>(?:[，,。！].*)?)',text)
    if not m or NEG.search(m['act']) or NUMBER.search(m['act']) or HARD.search(text):return
    if not ev.paired((DIRECT,),.93,.52) or not ev.agrees(*m.span('act'),OUT):return
    a,b=m.span('new')
    if ev.agrees(a,b,NEW,.54):
        return text[a:],'repeatedAction'


def qualify(text,ev):
    # Same action and object, explicitly corrected pronoun echoed after it.
    m=re.fullmatch(r'(?P<agent>你|您|我|咱们|你们|我们)(?P<op>帮|替|给)(?P<old>他|她|我|你|您)'
                   r'(?P<act>[一-鿿]{2,7})[，,。]'+PAUSE+
                   r'(?P<new>(?P=agent)(?P=op)(?P<other>他|她|我|你|您)(?P=act)(?:吧|啊|就好)?)'
                   r'[，,]我说的是(?P=other)(?P<tail>(?:[，,。！].*)?)',text)
    if (not m or m['old']==m['other'] or m['other']!='我' or m['agent']=='我'
            or NEG.search(m['act']) or HARD.search(text) or re.search('买|寄|发|取|签|交|送|办|报|填|写|借|帮|给',m['act'])):
        return
    if ev.paired((DIRECT,IMPLICIT),.91,.54) and ev.agrees(*m.span('old'),OUT) and ev.agrees(*m.span('other'),NEW):
        return m['new']+m['tail'],'repeatedRecipient'


def direction(text,ev):
    # Swapped actions followed by an explicit check and a repeated object.
    m=re.fullmatch(r'(?P<lead>[^，,。！？]{1,20}?)(?P<need>(?:要|得|准备|需要)?)(?:去)?(?P<verb>把|将)(?P<obj>[一-鿿]{1,6}?)'
                   r'(?P<old>扩大|缩小|放大|缩短|延长|调高|调低|增加|减少|降低|升高|提前|推迟)'
                   r'[，,。]'+PAUSE+r'(?:等一?下[啊哎]?)?(?:我)?(?:刚|刚刚|又|重新)?(?:看|查|确认)(?:了|过)?'
                   r'(?:这里|上面|那边|原文|图上|纸上|要求|说明|一下|清楚|这边)?(?:写的|写着|了)?[，,](?:是)?'
                   r'(?P<new>(?P=need)(?P=verb)(?P=obj)(?P<change>[一-鿿]{2}))(?P<tail>(?:[，,。！].*)?)',text)
    if not m or NEG.search(m['lead']+m['obj']) or NUMBER.search(m['obj']):return
    pairs=(('扩大','缩小'),('放大','缩小'),('缩短','延长'),('调高','调低'),('增加','减少'),('降低','升高'),('提前','推迟'))
    if (any({m['old'],m['change']}==set(pair) for pair in pairs) and ev.paired()
            and ev.agrees(*m.span('old'),OUT) and ev.agrees(*m.span('change'),NEW)):
        return m['lead']+text[m.start('new'):],'oppositeAdjustment'


def propose(text,ev):
    if (len(text)>76 or any(r.search(text) for r in (FORK,HISTORY,NOISE))
            or text.count('？')+text.count('?')>1 or ('？' in text and not text.endswith('？'))):
        return
    for op in (donor,orientation,negate,qualify,direction):
        result=op(text,ev)
        if result:return result

