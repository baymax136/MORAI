"""Source-only corrections of interrupted constructions, on explicit request.

Offsets always refer to an unchanged string. We require a unique feasible
cut. Contrast, quotation, a second speaker, unresolved intent, instructions
to keep a recording and transactions are hard stops. Calls do not modify
the underlying audio, raw text or automatic output.
"""
import re
from turnspan19 import SAME,IMPLICIT,DIRECT,MULTIPLE,REPEAT,OUT,NEW,REASON
import adjudicate19 as base
import selfrestart19 as echo

REST=r'(?P<rest>(?:[，,。！？?!].*)?)'
COMMA=r'[，,]'
END=r'(?=[，,。！？?!]|$)'
PAUSE=r'(?:[，,]?[嗯呃啊][，,]?|[，,])'
START=r'(?:^|(?<=[，,。！？?!]))'
COUNT=r'(?:[一二两三四五六七八九十百零〇0-9]{1,4})'
CHECK=re.compile(r'再检查|重新确认|暂时|不确定|据说|先别|候选|待定|有可能|你刚说|听见|不能确认|你说|他说|她说|怎么说|'
                 r'不太清楚|没听懂|听不清|口误吗|哪个|哪种|有没有|地址|账单|姓名|账户|病历|价格|金额|排班|机票|车票|订单|'
                 r'下单|交款|收件|发货|发到|撤销|报警|原句|逐句|原样|逐个|照样|列举|内容不变|两[句话次个种]|当作|约定|'
                 r'用于|提到了|说过|不是不|并非|也不对|没错|不同|对比|顺序|逐条|顺口溜|模仿|照着|照录|顺着读|不能改|[a-zA-Z_+%@“”《》]')
CANCEL=r'[，,。](?:[哎诶哦啊呃嗯][，,]?)?(?:不|不对|不是|错了|我说错了)[，,]'
HOLD=re.compile(r'条件|如果|要是|或者|分别|同时|各自|轮流|一组|二组|两个|前者|后者|依次|每次|一边|本来|已经|之前|又要|'
                r'第一[种次个]|第二[种次个]|然后再|相反|再来|再去|提醒|选择|也可以|还有[另一]|跟刚才|也要|除非|改不改|不一定|不见得')
WITNESS=r'(?:我)?(?:看|查|核对|复核|确认|问)(?:一下|过了|了|了下|过|了一下)'
SLOT=r'(?:'+COUNT+r'(?:日|号)|(?:星期|周)[一二三四五六日天])'

def final_decision(text,ev):
    """Keep the lookup, all final qualifiers and the untouched suffix."""
    m=re.fullmatch(r'(?:我看是|我觉得是|应该是|我估计是|可能是|大概是|我以为是|我猜是)'
             r'(?P<old>'+SLOT+r')'+CANCEL+r'(?:是)?(?P<other>'+SLOT+r')[，,](?P<check>'+WITNESS+r')[，,]'
             r'(?:最终|最后)?(?:确认|确定)(?:是|在)(?P<final>'+SLOT+r')(?:上午|下午|早上|晚上|中午)?'+REST,text)
    if m:
        dates=[m[k] for k in ('old','other','final')]
        kind=lambda s:'周' if s.startswith(('周','星期')) else s[-1]
        if (len(set(dates))==3 and len({kind(t)for t in dates})==1
                and not re.search('改天|另外|是不是|大概吧|再看|都|[?？]',m['rest'])
                and ev.paired((DIRECT,MULTIPLE),.90,.50)
                and echo.within(ev.plans(),m.span('old'),OUT)
                and echo.within(ev.plans(),m.span('final'),NEW)):
            return 0,m.start('check'),'verifiedDate'
    # An abandoned pair of entrances. A destination must not inherit
    # any other person's task, deadline or handoff from a discarded slot.
    place=r'(?:[东西南北正侧后前]门|[东西南北]区|[东西南北]入口|[东西南北]出口)'
    m=re.fullmatch(r'(?P<head>(?:咱们|我们|大家|我|你们)?(?:就|先|直接)?)'
              r'(?P<old>(?:去|到|走)'+place+r')'+CANCEL+r'(?P<middle>'+place+r')'
              r'[，,](?:哎|诶|哦)?(?:我)?(?:记错了|看错了|说错了)[，,]'
              r'(?P<end>(?:去|到|走)'+place+r')'+REST,text)
    if (m and len({m[k][-2:]for k in ('old','middle','end')})==3
            and not re.search('接[人他她]|再|接着|然后|一起走|都要|[？?]',m['rest'])
            and ev.paired((DIRECT,MULTIPLE),.63,.76) and max(p.score for p in ev.plans())>.94
            and ev.agrees(m.end('old')-2,m.end('old'),OUT,.96)
            and ev.agrees(m.end('end')-2,m.end('end'),NEW,.96)):
        return m.start('old'),m.start('end'),'recalledLocation'
    # Reversal repeats the same lexical predicate with an explicit ban.
    # Never turn a prohibition into an affirmative request.
    m=re.fullmatch(r'(?P<prefix>(?:咱们|我们|你们|大家|我|你)?(?:今天|明天|这次|等会儿)?)'
              r'(?P<old>(?:坐|搭|乘|走|去|穿|戴|买|拿|用|选|带|吃|喝|开|选用|骑|乘坐)[一-鿿]{1,5})'
              r'[，,](?:哎|诶|哦|啊)?(?:我|刚才我|我刚才)?(?:说反了|讲反了)[，,]'
              r'(?P<last>(?:别|不要)(?P=old))'+REST,text)
    if (m and not (base.NEG.search(m['old']) or base.NUMBER.search(text) or re.search(
            '我|你|他|她|它|们|给|再|还是|一|就是|找|已经|让|跟|药|票|给|然后|[问听叫请发转]',m['old']))
            and not re.search('搞错|我说|刚刚|刚才|[？?]|是吗|也得|还是|不对|答应|除非|不行|改成',m['rest'])
            and ev.paired((DIRECT,),.96,.61) and ev.agrees(*m.span('old'),OUT,.94)
            and ev.agrees(*m.span('last'),NEW,.72)):
        return m.start('old'),m.start('last'),'reversedAdvice'

# Require both a reason for declining the original vehicle and the
# still complete replacement. Keep the party size and both units.
def reasoned_transport(text,ev):
    m=re.fullmatch(r'(?P<old>(?:租|叫|坐|包|打|订|开|用)(?:个|一辆|辆|一台)?(?:中巴|大巴|大巴车|旅游车|面包车|小巴|商务车|客车|小汽车|轿车|出租车|小车))'
            r'[，,](?:算了|不对|换一个|哎不|等等)[，,]'
            r'(?P<reason>(?:咱们|我们|这次|一共|大家)(?:一共|总共)?(?:只有|就|只有这么|才|总共才)'
            +COUNT+r'(?:个)?人)[，,]还是(?P<new>(?:租|叫|坐|包|打|订|开|用)'
            +COUNT+r'辆(?:车|出租车|轿车|小车|面包车|商务车|客车|汽车|中巴|大巴|大巴车))(?:吧|好了|算了)?[。！!]?',text)
    if m:
        a,b=m.span('reason')
        i,j=m.span('new')
        if (all(p.mode in (SAME,DIRECT) for p in ev.plans())
                and any(p.mode==DIRECT and p.score>.54 and all(p.tags[t]==REASON for t in range(a,b))
                        and sum(p.tags[t]==NEW for t in range(i,j))>=.5*(j-i) for p in ev.plans())):
            return 0,a,'explainedTravel'


# Repeated stems range in size from one interrupted syllable to two
# identical predicates around an unambiguous beneficiary. No association
# between the subject of a previous sentence and a new utterance.
GIVE=re.compile(START+r'(?P<act>提供|准备|安排|推荐|设计|组织|发放|展示|介绍|制作|提供了|准备了|安排了|提供过|提供一些)'
        r'(?P<prep>给|为|向)(?P<receiver>(?:所有|全体|各位|这些|在场的|我们|咱们|每位|每个)?'
        r'(?:同学|同事|师生|员工|老师|教师|职工|学生|小朋友|读者|观众|居民|用户|会员|队员|朋友|大家|嘉宾|志愿者|新成员|家长|孩子|新人)(?:们)?)'
        r'(?P=act)(?P<what>(?:一[个套项些场种件系列]|更|很多|多种|非常)[一-鿿]{2,18})')
OBJECT=re.compile(r'(?P<lead>需要|最好|应该|麻烦|记得|请|先|希望|让|要求|建议|准备|打算|考虑|想|可以|要|得)?'
       r'(?P<handle>把|将|关于|整理|梳理|核对|收集|统计|查看|调查|了解)'
       r'(?P<whole>(?:整个|所有的|全体|全部的|这个|这些|本次|当前的|今年的|这次的)[一-鿿]{2,5})[，,](?:呃[，,]?)?'
       r'(?P=whole)(?P<tail>协会|学会|联盟|团队|委员会|学校|俱乐部|工作室|工作组|服务中心|研究院|研究所|办公室|代表|代表团|理事会|领导小组|办公室|中心|小组|部门|计划|活动|项目|公司|工厂|机构|组织)'
       r'的(?:全部|详细|所有|完整)?(?P<object>名单|清单|信息|数据|方案|计划|记录|明细|材料|表格|汇总|档案|基础信息|联系人|联系方式)'
       r'(?P<end>(?:都|一起|一并|全|再|先|都要|都给我|先给我|给我)?(?:核对|看|找|拿|处理|交|放|发送|统计|汇总|审查|整理|收集|梳理|汇报|发过来|找出来|发出来|准备|汇集|列出来))?')
RELAUNCH=re.compile(r'(?P<lead>(?:能|能够|可以|想|想要|准备|打算|应该|需要|最好|会|先|再|要))'
          r'(?P<verb>送|买|拿|做|准备|给|找|选|挑|带|用|订|画|租|借|设计|制作|安排|提供)'
          r'(?P<unit>一?[个张件本份只条套台家次间种场段位把包支])(?P<head>[一-鿿])'
          r'[，,](?:[呃嗯啊][，,]?)?(?P<second>(?P=lead))(?P<redo>做)?(?P<renew>(?P=verb))(?P=unit)'
          r'(?P<extra>(?:[一-鿿]{1,5}的)?)(?P<whole>(?P=head)[一-鿿]{1,5})')
HESITATE=re.compile(r'(?P<lead>大概|差不多|估计|我们|咱们|一共|计划|准备|打算|预计|想|希望)'
        r'(?:就是|我们|咱们|总共|大概要|就|到时候|会|一共){0,2}(?P<pre>安排|需要|招|招聘|选择|准备|打算|组织|预备|希望|推荐|挑选|要)'
        r'(?:[，,](?P=pre))?(?:招聘|安排|再招|给|找|挑选|招|推荐|准备|挑|组织|选择|加|订|买|举办|请)?'
        r'(?P<old>一(?P<u>[家位个场本件张只台]))[，,]?(?P<cue>[呃嗯啊][，,]?)?'
        r'(?P<n>[两三四五六七八九二])(?P=u)(?P<echo>(?P=n)(?P=u))?'
        r'(?P<obj>人|同事|同学|老师|嘉宾|志愿者|员工|游戏|项目|节目|故事|晚会|球员|学生|选手|活动|代表|问题|话题|主题|方案|作品|演讲|比赛|讲座|答题环节|队员|公司|小组|单位)')
DUPNEG=re.compile(START+r'(?P<first>不太|不怎么|不大|不是很)(?P<act>愿意|想要|想|爱|喜欢|打算|希望|敢)'
          r'(?P<verb>买|看|去|说|做|吃|喝|试|逛|玩|穿|换|参加|考虑|使用|学习|了解|接触)的[，,]'
          r'不(?P<target>(?P=first)(?P=act)(?P=verb))(?P<obj>[一-鿿]{2,8})[。！!]?$')


def natural(text,ev):
    same=lambda:ev.paired((SAME,IMPLICIT,REPEAT),.86,.52)
    for m in GIVE.finditer(text):
        if not m['act'] in ('提供','准备','安排','推荐','设计','组织','展示','介绍','制作'):continue
        if re.search('分别|各自|分工|谈到|交代|已经|以前|分给|然后|另外|一起|两个|第一次|一方面|同时|先后|分开|分批|这次说',m['what']):continue
        if m['prep']=='向' and m['act'] not in ('提供','推荐','展示','介绍'):continue
        if same():yield m.start(),m.start('prep'),'resumedBeneficiary'
    for m in OBJECT.finditer(text):
        if m['handle'] in ('把','将') and not m['end']:continue
        if re.search('其他|还有|别的|另|共同|其他|来回|再次|认真|对比|重复|强调',text):continue
        if ev.paired((SAME,IMPLICIT,REPEAT),.90,.50) and not base.NUMBER.search(m['whole']) and not base.NEG.search(m['whole']):
            yield m.start('whole'),m.start('tail')-len(m['whole']),'extendedOrganisation'
    for m in RELAUNCH.finditer(text):
        if re.search('不|每|多|少|不同|另|第|都|两个|这两个|还是|之后|前面|刚才|几个|也要|前面|安排好|一起给',m[0]):continue
        if m['redo'] and m['verb']!='送':continue
        whole,head=m['whole'],m['head']
        if (re.search('他|她|我|它|你|另|人|第|好|大|小|低|高|贵|旧|新|近|远|老|慢|快|长|短|宽|窄|热|冷|红|白|黄|黑|蓝|绿|金|银|茶|水|钱',head)
                or base.NUMBER.search(m['extra']+head) or base.NEG.search(m['extra']+head)):continue
        idx=ev.editor.index.words
        if (any(idx.get(whole[:n],0)>=4 for n in range(2,min(len(whole),4)+1)) and same()
                and re.match('贺卡|照片|照片墙|鲜花|笔记本|明信片|纪念品|海报|宣传册|礼物|礼品|请柬|手机|电脑|相机|展板|图书|笔记|蛋糕|背包|玩具|文具|茶杯|围巾|相册|桌子|台灯|课本|词典|雨伞|画册|视频|手工|日历|文件夹',whole)):
            a=m.end('lead')
            if m['lead']=='可以' and text[:m.start('lead')].endswith('可'):
                # The duplicated onset belongs to the same modal.
                if m['redo']:continue
                yield m.start('lead')-1,m.start('second'),'repeatedModal'
            else:
                yield a,m.start('renew'),'extendedGift'
    for m in HESITATE.finditer(text):
        if (not m['cue'] and not m['echo'] or re.search('每|一个一个|分|轮|平均|次序|按|组人|两两|三个一|两人一|分批|人一组|一人|两次|一天|先后|几次|前面|另|每人|再来|递增|一对一|分别|轮流|表演顺序|份额|加上|对比|原来|之前|几组|二选一|原计划|和|或|[?？]',text)
                or not re.match('^(?:来|到|做|参加|负责|帮|在|过来|就|吧|[，,。！!]|$)',text[m.end():])
                or m['u']=='位' and m['obj']not in ('同事','同学','老师','嘉宾','志愿者','员工','代表','选手','学生','队员')
                or m['u']=='个' and m['obj'] in ('公司','单位')
                or m['u'] not in ('个','位','场')):continue
        if (m['cue'] and m['pre'] in ('需要','招','招聘','安排','准备','要') and text.count(m['pre'])==2 and same()
                or m['echo'] and ev.paired((IMPLICIT,),.88,.55)):
            yield m.start('old'),m.start('echo') if m['echo'] else m.start('n'),'resumedMeasure'
    for m in DUPNEG.finditer(text):
        if (not re.search('并不|另|没|其实|算是|也不|不是不|不如|相比|愿不愿意|更|反而|[？?]|但是|两种|有的人|有些人|各人|有的|另有|一个是|一类',text)
                and re.search(r'(?:可能|也许|就|真|也|只是|其实|比较|还|不免|好像|觉得|有点|他|她|我|你|他们|大家|很多人)(?:会|就会|也会|还是|觉得|会比较)?[，,](?:[嗯啊呃][，,])?$',text[:m.start()])
                and not re.search('那种|这个|那个人|的人|但是|吗|呢|谁|也不|的|又|说的|过|到|给|他|她|你|我|不|没|也|去|过来',m['obj'])
                and not base.NUMBER.search(m['obj']) and same()):
            yield m.start(),m.start('target'),'restartedReluctance'


# In a single uninterrupted question a false start with a passive
# auxiliary may be followed by an active predicate on the same audience.
# A completed passive clause or a second participant would change roles.
QUESTION=re.compile(r'(?P<lead>什么样的|什么样|什么|哪种|怎样的|哪些|什么类型的|哪一类)'
      r'(?P<kind>活动|节目|游戏|比赛|内容|课程|话题|书|书籍|方式|表演|环节|故事|设计)'
      r'(?:最|更|才)?(?:能|可以|能够)(?P<cue>受)'
      r'(?P<group>小朋友|小孩儿?|孩子们?|学生们?|观众|同学们?|读者|家长|居民|年轻人|游客|老年人|大家)'
      r'[，,][呃嗯][，,](?P<verb>吸引|打动|调动)(?P=group)(?:呢|啊|呀)?[？?]')
NIGHTS=re.compile(r'^(?P<lead>(?:我们|这次|这趟|行程|时间|总共|一共|应该是|安排|准备|计划|玩|住){0,3})'
        r'(?P<old>'+echo.UNITS+r'天)[，,](?:[呃嗯][，,]?)?(?P<new>(?P=old)(?P<times>'+echo.UNITS+r')夜)[。！!,，]')
SMALL_DAY={'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10}
def narrowing(text,ev):
    for m in QUESTION.finditer(text):
        if (m['verb'] in ('吸引','打动') and ev.paired((SAME,REPEAT,IMPLICIT),.95,.75)
                and not re.search(r'欢迎|受不受|喜欢|也能|同时|两个问题|另一边|刚才|他说|同意|赞成|怎么说|意思是',text)):
            yield m.start('cue'),m.start('verb'),'interruptedVoice'
    m=NIGHTS.match(text)
    if m:
        nights=SMALL_DAY.get(m['times'])
        days=SMALL_DAY.get(m['old'][:-1])
        if (nights and days and days==nights+1 and not re.search(
                '前|后|每|其他|另|不同|都|加|包括|期间|下来|算上|重复|两趟|一趟|一共几|次|分别|另外|还有|和|、|[？?]',text)
                and (m['lead'] or '。'==m[0][-1]) and not re.search(r'^[一二三四五六七八九十两]',text[m.end():])):
            # Verify the complete duration in a local two-phrase view.
            local=base.Evidence(ev.editor,m[0])
            if (local.paired((IMPLICIT,REPEAT),.86,.53)
                    and local.agrees(*m.span('old'),OUT,.9)
                    and local.agrees(m.start('new'),m.start('new')+len(m['old']),NEW,.78)):
                yield m.start('old'),m.start('new'),'extendedDuration'

# Explicit revision proposals, including inherited ones, must also clear
# the decisions below. A speaker may be asking someone else to decide,
# describing a condition for a future decision, or quoting another view.
PENDING=re.compile(
    r'(?:等|让|留给|交给|由|问问)(?:我|你|他|她|您|你们|他们|她们|大家|主管|部长|领导|经理|对方|同事|老师|负责人|小[一-鿿])'
    r'(?:本人|自己|来|再|回来|去|确认后|看完|开会后)?(?:决定|确定|拿主意|做主|定夺|敲定|拍板)|'
    r'(?:确认|核对|查清楚|核实|问明白|问过|商量|讨论|复核|再看|确认了|同意)(?:完|过|好|了)?'
    r'(?:之后|后|以后)[，,]?(?:再|才|看|另|决定|定|安排)|'
    r'没(?:有)?(?:确认|查到|核实|核对|同意|决定|定下来)(?:就|之前|先|一定|不能)|'
    r'(?:正等着|还要等|还得等|需要等|正等|要等到).{0,6}(?:核实|答复|确认|审批|同意)|'
    r'(?:才能|才可以|之前不|之前别|才算|以后才能|另行通知|不确定|还没敲定|没拍板)[了的]?[。！!？?，,]|'
    r'[，,。](?:这|那|以上|这些|那些)(?:都|才|就|可)?是(?:他|她|你|您|他们|她们|对方|别人|大家|同事|老师|主管|领导|经理)(?:刚才|本人)?的?(?:话|决定|意见|说法|口述|要求|原意|发言|意思|说的)[啊嘛]?[。！!？?，,]|'
    r'[，,。](?:这段|这句|上面|以上)(?:话)?(?:我|他|她|你)?(?:是|都)?(?:在)?(?:照读|照着读|复述|转述|模拟|模仿|引用|重读)')
FISCAL=re.compile(r'票据|发票|支票|税款|尾款|货款|余款|定金|账款|预付|退款|押金|汇款|处方|药量|剂量|欠条|收据|流水|退货单')
AFTER=re.compile(r'(?:再|然后|另外|继续|还要|多)?(?:加|补|扣|退|还|换|付|减|拿走|收回|作废|退掉|还给|退回)(?:去|了|掉|回|出来|我|他|对方)?[一二三四五六七八九十两百千万0-9]')
SHIFT_PARTY=re.compile(r'(?P<a>[我你他她]们?)(?:想|也|只|还是|还|就)?(?:选|要|拿|穿|买|点|用|坐|吃|做|喝|住|参加)'
                       r'(?P<slot>[一-鿿]{2,7})[，,](?:哎|诶|嗯|哦)?(?:不|不对|不是)[，,](?P=slot)(?:太|有点|不太|不够|实在|好像|比较|没|已经|早就)')
def unresolved(text,y):
    if PENDING.search(text):return True
    if FISCAL.search(text) and AFTER.search(text) and len(base.NUMBERS.findall(text))>len(base.NUMBERS.findall(y)):
        return True
    m=SHIFT_PARTY.search(text)
    if m and re.search(r'[我你他她]们?(?:要|换|来|选|拿|买|穿|用|点|喝|吃|换成|想|坐)',text[m.end():]):
        return True
    return False

def review(editor,text,result):
    if (isinstance(text,str) and len(text)<=140 and result[0]!=text and unresolved(text,result[0])):
        return base.prior.keep(text)
    if (not isinstance(text,str) or not 6<=len(text)<=94 or result[0]!=text
            or any(result[1].get(k) for k in base.META)
            or any(v and 'fallback' in k.lower() for k,v in result[1].items())
            or not hasattr(editor,'heads') or not all(k in editor.heads.text for k in ('turn','dialog'))):
        return result
    from polish19 import LITERAL, CONTRAST, VERSIONS
    from textguard19 import NO_EDIT
    if (any(rx.search(text) for rx in (base.prior.RECORD,NO_EDIT,LITERAL,CONTRAST,VERSIONS,
                base.respect19.EXACT,base.literalspan19.EXACT,base.RISK,echo.RISK,base.MONEY,CHECK,HOLD,echo.LIMIT))
            or base.reported19.retain(text) or base.downstream19.hold(text)):
        return result
    ev=base.Evidence(editor,text)
    candidates=[v for fn in (final_decision,reasoned_transport) if (v:=fn(text,ev))]
    if not (base.WAIVER.search(text) or re.search(echo.NEVER,text)):
        candidates.extend(natural(text,ev))
        candidates.extend(narrowing(text,ev))
    if len(candidates)!=1:return result
    a,b,kind=candidates[0]
    if not 0<=a<b<len(text):return result
    y=text[:a]+text[b:]
    if (unresolved(text,y) or not base.prior.original(text,y) or base.loss(text,y)
            or any(m[0] not in text for m in base.BAD.finditer(y))
            or any(y.count(q)!=text.count(q)for q in ('吗','?','？','没','未','别','无','禁止','不能','不准','不得','不行','不要','不想','不许','不让'))
            or re.search('做送|买买|个个|送送|会会|是是|可可以|该该|以做|给给|错了就|[的把和]，$',y)):
        return result
    return y,dict(explicitRevision=1,spontaneous=1,sourceProjection=1,planType=kind)

