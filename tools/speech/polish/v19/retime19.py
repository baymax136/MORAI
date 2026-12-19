"""Check the scope of a change of plan or several *named* count repairs.

Preview only. A single pair of predicted boundaries can accidentally
span two independent corrections. Check both local predictions, or a
complete repeated list whose arguments can be joined by name. For a
plan change keep the original agent, intervening reason, final hedge,
and follow-up. No substitution, conversion, or arithmetic is allowed.
"""
from dataclasses import dataclass
import re
import repairframe19 as frame
import projection19 as gate

P='，,。；;、 '
BREAK=r'[，,。；;、 ]+'
N=r'(?:[一二三四五六七八九两]|[一二三四五六七八九]?十[一二三四五六七八九]?)'
UNIT=r'[本个块件只面条盒双瓶袋包份张支套箱对台把册颗卷副幅顶根盏盆盘组桶束捆页摞]'
COUNT=re.compile(N+UNIT)
QUANTITY=re.compile(r'([一-鿿]{2,8}?)(准备|预留|打印|复印|摆放|安排|保留|需要|'
                    r'[领放拿取做贴挂插印借搬摆要用切带选留订裁备装买分铺配拆收租换挑寄洗发])'
                    r'('+N+')('+UNIT+')')
VALUE=re.compile(r'([一-鿿]{1,2}?)('+N+')('+UNIT+')')
SLIP=r'(?:我?(?:刚才|刚刚|刚)?|(?:刚才|刚刚)我)(?:说|报|记|讲|念|数|弄)错了?'
MISTAKE=r'(?:不对|口误|'+SLIP+r')'
CUE=re.compile(MISTAKE)
FILL=r'(?:(?:等等|等一下|[哦噢哎唉啊呃嗯诶欸])(?:[，, ]+)?)?'
HEAD=re.compile(r'^'+FILL+MISTAKE+BREAK)
END=re.compile(r'([。！!]?)$')
NONFINAL=re.compile(
    r'[你我他她它咱]|慢[点着]|且慢|停一?下|打住|先停|先等|再说|等(?:待|人|开会|电话|回复|消息|领导|别人|到|一[等下]|等)|'
    r'看(?:看|大[家伙]|其他|能不能|情况|结果|哪个)|问|觉得|想想|不行|不对|不算|作废|说|念|前一|之前|以后再|'
    r'第[一二三两]|[上下]一|刚才|原话|改口|[这那]句|撤|收回|同意|再定|想好|决定|暂|示范|商量|选项|选择|'
    r'待[核确认]|确认|核实|核对|检查一下|[哪谁]|不[是定同变]的|不[肯断好想对干能行]|不同|反对|作数|否决|'
    r'有意见|放弃|看着办|随[便口]|[吗呢么]|照[念读记录]|别[写记听删漏说提]|不[记录要]|没[定想说]|'
    r'留[下着]?(?:痕|原文|原[句话])|原样|只能|只[是有]|还没|假的?|好像|或许|也许|未必|哪里|会不会|不如|'
    r'估计|大概|还要|还得|好[不么]|怎么样|行[不吗]|算了|算不|两[者种个套句]|全都|[先再]按|还是(?:按|照|先|别|用|那|这|前|后|第|最|原|上|下)')
NUMERIC_RISK=re.compile(r'[一二三四五六七八九十两零百千万亿]|每|另|只要|也是|左右|约|限|更|大概|差不多|还|加上|'
                        r'不要|不能|不|没|就|也|从|才|只|合计|总共|要是|可能|如果|剩下|原来|其[余他]|'
                        r'刚才|小[张王李赵]|[他她你我它咱]|要求|[份元钱病针药卡号单人名]|说|讲(?!义|台|桌|堂)')
CHANGE=r'(?:[，,。；; ]+'+FILL+r'算了[，, ]*)'
DAY=(r'(?:[今明后当]天|大后天|[今明][早晨晚夜]|[早晚]上|下午|上午|中午|傍晚|'
     r'(?:下下|下|本|这)?(?:个)?(?:星期|礼拜|周)(?:[一二三四五六日天末])?|'
     r'(?:下下|下|本|这|上)个?月|月[底初末]|年[底初末]|[今明后]年)')
TIMED=re.compile(r'(?P<topic>[一-鿿]{2,9}?)(?P<when>'+DAY+r')再(?P<action>[一-鿿]{1,4})')
CHOICE=re.compile(r'(?P<topic>咱们|我们|我俩|咱俩|咱|我)(?P<action>[一-鿿]{2,10})吧')
PLAN=re.compile(r'(?P<prior>[一-鿿]{4,16})'+CHANGE+r'(?P<reason>[一-鿿]{2,16})'+BREAK+
                r'(?P<answer>[一-鿿]{2,15})(?P<rest>(?:[，,。；; ]+[一-鿿]{2,18})?[。！!]?)')
UNCLEAR=re.compile(r'[\n0-9？?…：:“”‘’"「」]|说(?:过|了)?算了|没(?:有)?说|让.{0,5}算了|'
                   r'不对|说错|原[定先]|原来(?!的[一-鿿]{2,5}[。！!]?$)|暂时|暂定|暂且|还是不|拿不准|[吗么]|不一定|好不好|行不行|'
                   r'另[一外]|另有|[举假示]例|举个|[假要]如|如果|除非|再问|不是|其他|不算|还没(?:定|决定|说|想|确定)|'
                   r'都行|都要|两个|两种|看情况|先别|再说|听[说见]|再想|未定|想改|改回|上一个|后者|前者|'
                   r'等.{0,6}(?:表态|同意|看|再|通知|确认|商量)|先等|开玩笑|随便|不要|改成|一会儿|再看(?:看|吧|[，。]|$)|考虑|就当|没准')
RISK=re.compile(r'收据|签|款|额度|资金|电源|电子邮件|密码|诊|吃药|钱|货币|权限|文件|配置|账|汇|医|治疗|退订|预订|退货|订单|'
                r'买票|机票|[杀删停]掉|关机|取款|寄钱|发给|转发|转账|打款|[锁税码]|报警|辞职|任命|辞退|发货|出货|承诺')
REASON=re.compile(r'怕|担心|来不及|耽误|赶不上|别误|太|有点|不[够好合便舒方行]|没有|没[开通信带剩位空电]|'
                  r'在(?:施工|修|下雨|刮|装修|排队)|有(?:积水|雨|风|雾|人|点|事|课)|'
                  r'完了|坏了|满了|丢了|忘了|堵|人多|[大热冷滑挤远近高低重贵少紧长慢晚多忙晒难]了?$')
ROUTE=re.compile(r'坐|乘|搭|骑|走|开车|步行|打车|跑|绕|从.{1,6}(?:走|过|进|出|穿|绕)')
BLOCK=(frame.DANGER,frame.PROTECTED,gate.UNCERTAIN,gate.REPORTED,gate.UNCLEAR,gate.ASK,gate.REFUSED,
       gate.BOUND,gate.BLAME,RISK)


def safe(x):
    return gate.safe_request(x) and not any(m.search(x) for m in BLOCK)


def localized(editor,text,old,new,prior=''):
    """Verify the complete old/new spans, not just the presence of a slip."""
    for key in ('revision','spoken'):
        f=frame.predict(editor,text,key)
        if (f and f.prob>.985 and f.strength>-.18 and f.prior==prior and
                f.old==old and f.new==new and not f.event and not f.rest.strip('。！!')):
            return f.prob


@dataclass(frozen=True)
class Item:
    name:str
    action:str
    number:str
    unit:str

    def quantity(self):
        return self.action+self.number+self.unit

    def __str__(self):
        return self.name+self.quantity()

    def compatible(self,new):
        return ((self.name,self.action,self.unit)==(new.name,new.action,new.unit)
                and self.number.replace('两','二')!=new.number.replace('两','二'))


def item(text,subject=None):
    found=(VALUE if subject else QUANTITY).fullmatch(text)
    if not found:
        return
    z=Item(subject,*found.groups()) if subject else Item(*found.groups())
    if not NUMERIC_RISK.search(z.name):
        return z


def parts(original):
    result=[item(p) for p in re.split(BREAK,original)]
    if not 2<=len(result)<=4 or None in result:
        return
    names=[z.name for z in result]
    if any(sum(k in s for s in names)!=1 for k in names):
        return
    return result


def list_change(editor,text,end):
    first=CUE.search(text)
    if not first:
        return
    # Keep the full list including its separators for the learned span.
    front=re.sub(r'(?:'+BREAK+FILL+r')$','',text[:first.start()])
    old=parts(front)
    start=text[len(front):].lstrip(P)
    if not old or not (m:=HEAD.match(start)):
        return
    answer=start[m.end():]
    change=parts(answer)
    if not change or len(change)!=len(old):
        return
    by_name={z.name:z for z in change}
    if any(z.name not in by_name or not z.compatible(by_name[z.name]) for z in old):
        return
    prob=localized(editor,text+end,front,answer)
    if not prob:
        # A span can end at the first corrected value. Verify the
        # entire left list and require an independent complete prediction
        # for every pair, using exactly the speaker's own cue.
        f=frame.predict(editor,text+end)
        if (not f or f.prior or f.old!=front or f.event or f.prob<.99 or
                f.new!=str(change[0]) or f.strength<-.1):
            return
        scores=[]
        for z in old:
            new=by_name[z.name]
            pair=str(z)+f.link+str(new)+end
            p=localized(editor,pair,z.quantity(),new.quantity(),z.name)
            if not p:
                p=localized(editor,pair,str(z),str(new))
            if not p:
                return
            scores.append(p)
        prob=min(scores)
    if prob:
        return '，'.join(str(by_name[z.name]) for z in old)+end,prob,'namedList'


def separated(editor,text,end):
    """The first change is local. The second explicitly recalls its item."""
    m=re.match(r'([一-鿿]{4,15})'+BREAK+FILL+MISTAKE+BREAK+r'([一-鿿]{3,6})('+BREAK+r')',text)
    if not m or not (a:=item(m[1])) or not (b:=item(m[2],a.name)) or not a.compatible(b):
        return
    other=text[m.end():]
    k=re.match(r'([一-鿿]{4,15})'+BREAK+FILL+r'([一-鿿]{2,8}?)'+SLIP+BREAK+r'([一-鿿]{3,6})$',other)
    if (not k or not (c:=item(k[1])) or c.name!=k[2] or a.name in c.name or c.name in a.name
            or not (d:=item(k[3],c.name)) or not c.compatible(d)):
        return
    p=localized(editor,text[:m.end(2)]+'。',a.quantity(),b.quantity(),a.name)
    q=localized(editor,other+end,c.quantity(),d.quantity(),c.name)
    if p and q:
        return str(b)+m[3]+str(d)+end,min(p,q),'separateCounts'


ADDRESS=re.compile(r'(?:从|经过|走|去|到)([一-鿿]{0,6}?(?:小区|广场|车站|口岸|出口|入口|地库|天桥|大厦|通道|'
                   r'楼梯|桥|门|公园|走廊|隧道|楼|路|街|道|巷|坡|边|地面)(?:上|下|前|里|外|内|旁)?)'
                   r'(?:过去|穿过去|进去|出去|拐弯|走|进|出)?')


def antecedent(action,reason,answer):
    if not reason.startswith(('那边','那里','那儿')) or not (m:=ADDRESS.fullmatch(action)):
        return reason
    place=m[1]
    if (place in answer or place in reason or
            re.search(r'[这那或他她你我哪谁也又从到往经去不再先走]|好像|好几个|旁边',place)):
        return
    return place+reason


def action_pair(a,b):
    if (a==b or re.search(r'[不别没无让叫他她你我咱或吗呢吧怕想再才先就得替帮能敢要给]|还是|喜欢|可能|'
                          r'得去|觉得|说|对方|愿意|听|建议|认为|[零一二三四五六七八九十两百千万]',a+b)):
        return False
    if ROUTE.match(a) and ROUTE.match(b):
        return True
    return (a[0]==b[0] and (a[0] in '去喝吃选买穿带用拿借找点住看租玩画挑读洗做'
            or a[0]=='在' and a[-1]==b[-1]))


def reschedule(editor,s,head):
    m=PLAN.fullmatch(s)
    if (not m or m['prior']!=head[0] or UNCLEAR.search(s[len(head[0]):])
            or not REASON.search(m['reason']) or s.count('算了')!=1):
        return
    prior,reason,answer,tail=m.groups()
    if NONFINAL.search(tail):
        return
    topic,old=head['topic'],head['action']
    if re.search(r'跟|告诉|问|让|叫|说|我要|想|怕是|建议|不去|最好|改[到成]|能不能|是吧|以为|之前|会不会',reason):
        return
    if head.re is TIMED:
        z=re.fullmatch('('+DAY+')就'+re.escape(old)+'[吧啊]?',answer)
        if (not z or frame.equivalent_time(z[1],head['when']) or
                re.search(r'[不没别让要请叫能如果他她你我咱或再才就先吗几零一二三四五六七八九十两]|建议|认为|说|跟|准备|觉得',topic+old)
                or not re.match(r'怕|担心|来不及|赶不上|会|容易',reason)):
            return
    elif not answer.endswith('吧') or not action_pair(old,answer[:-1]):
        return
    # A reason can report a closed route. A separate attribute can have
    # an explicit no-change instruction. Neither is an order to activate a
    # service or undo the repair. Preserve these spans literally in output.
    safety=s.replace('算了','',1)
    if re.fullmatch(r'(?:这|那|那一|这条|那条|那个|这个)?(?:边|里|条路|线路|地铁|段路|车站|站)(?:还)?没开通',reason):
        safety=safety.replace(reason,'',1)
    if re.fullmatch(r'[，,。；; ]+(?:尺码|尺寸|款式|长[短度]|颜色|样式|大小|地点|位置|宽度|格式|数量)别改动?[。！!]?',tail):
        safety=safety[:-len(tail)]
    if not safe(safety) or not safe(topic+answer):
        return
    if head.re is CHOICE:
        reason=antecedent(old,reason,answer)
        if not reason:
            return
    offset=m.start('answer')
    for name in ('revision','spoken'):
        f=frame.predict(editor,s,name)
        if not f or f.prob<.9 or f.strength<-.18:
            continue
        start=len(s)-len(f.new)-len(f.rest)
        if (not prior.startswith(f.prior) or not f.prior.startswith(topic)
                or start!=offset or f.new.rstrip('吧')!=answer.rstrip('吧')
                or len(f.prior)+len(f.old)<len(prior)-1):
            continue
        return reason+'，'+topic+answer+tail,f.prob,'changeOfPlan'


# One local frame must never bind an unchanged second dimension to the
# first one. Treat the trailing explicit confirmation as an equality test.
AXIS=r'(?:长度|宽度|高度|厚度|深度|长|宽|高|厚|深)'
DIST=r'(?:毫米|厘米|公分|分米|米)'
MEASURE=re.compile(AXIS+N+DIST)
PAIR=re.compile(
    r'(?P<object>[一-鿿]{2,9}?)(?P<first>'+AXIS+r')(?P<old>'+N+r')(?P<unit>'+DIST+r')'
    +BREAK+r'(?:'+FILL+r'(?:'+MISTAKE+r'|不))'+BREAK+r'(?:是|改成)?'
    r'(?P<new>'+N+r')(?P=unit)'+BREAK+r'(?P<second>'+AXIS+r')(?P<kept>'+N+r')(?P=unit)'
    +BREAK+FILL+r'(?P=second)没(?:有)?说错了?'+BREAK+r'(?:还是|就)?(?P=kept)(?P=unit)(?:就行了?|没错)?(?P<end>[。！!]?)')
META_NOUN=re.compile(
    r'[说记讲问报读想念猜等非别没不能应或也再就才只让你我咱他她若假谁指按像先第每约剩另如例]|'
    r'试试|备选|大概|大约|可能|大致|本来|演示|一边|刚刚|以前|原来|示范|以为|好像|以后|'
    r'如果|意思|一起|两件|两种|先前|曾经|原先|以前|之前|上次|比方|其实|多次|传闻|暂|估计|听到|曾有|各自|原本|'
    r'要是|要不|宁可|宁愿|据|之所以|既然|反正|只要|尽管|即使|即便|按照|依照|有时|平时|每次|一直|一般|通常|'
    r'过去|当年|那年|当时|传言|模拟|对比|关于|稿子|原稿|转述|练习|临时|试做|样板|计划中|建议|提议|提醒|设想|限定|'
    r'通知|同学|老师|同事|甲方|乙方|朋友|领导|注意|开玩笑|消息|情景|假设|万一|复述|模拟|试验|比较|'
    r'^(?:是|那时|后来|如果|本该|最初|以前|还是|假定|猜测|或许|或者|认为|比如|先|听|有|得|要|好|跟|把|对|看|请|'
    r'该|才|当|但|别|让|帮|叫|在|像|跟|也|为|因|刚|其实|由|这边|那边|这里|那里|今天|以前|后来|本来)')
# A reading or lecture can itself be the subject of a calendar entry.
EVENT_NOUN=re.compile(r'(?:阅|晨|早|晚|精|默|朗|伴|诵|领)读(?:课|会|比赛)?|读(?:书|写|报|诗|者)(?:会|课|比赛)?|'
                      r'(?:试|演|主|宣|巡|开|听)讲(?:比赛|会|课)?|讲(?:座|堂|课|坛|解)')


def dimensions(editor,s):
    m=PAIR.fullmatch(s)
    if (not m or META_NOUN.search(m['object']) or
            m['first'][0]==m['second'][0] or
            m['old'].replace('两','二')==m['new'].replace('两','二')):
        return
    a=m['object']+m['first']
    b=m['unit']
    old,new=m['old']+b,m['new']+b
    keep=m['second']+m['kept']+b
    focus=s[:m.end('new')]+b+'。'
    # The full request includes "没说错", a negated slip. That
    # clause must match the unchanged dimension twice, literally.
    if not safe(focus) or any(v.search(s)for v in (frame.DANGER,frame.PROTECTED,RISK)):
        return
    prob=localized(editor,focus,old,new,a)
    if prob:
        return a+new+'，'+keep+m['end'],prob,'separateMeasurements'


WEEK=r'(?:周|星期|礼拜)[一二三四五六天日]'
MOVE=r'(?:改到|改在|改成|改为|换到|挪到)'
WEEKDAY=re.compile(WEEK)
RESCHEDULE=re.compile(MOVE+WEEK)
DIARY=re.compile(
    r'(?P<what>[一-鿿]{2,10}?)(?P<verb>原来说|原本说|定在|安排在|约在|放在|原定在?)'
    r'(?P<old>'+WEEK+r')(?P<act>去)?'+BREAK+r'(?P<change>'+MOVE+r')(?P<mid>'+WEEK+r')'
    +BREAK+r'(?:等等|等一下|等会儿?|等下)'+BREAK+
    r'(?P=mid)也(?:不行|不合适)'+BREAK+
    r'(?:(?:我)?(?:确认|核对)(?:过了|好了|了)'+BREAK+r'(?:最后|最终)?|最后|最终)'
    r'(?P<new>'+MOVE+r'(?P<day>'+WEEK+r'))'
    r'(?P<rest>(?:'+BREAK+r'(?:地点|位置|人数|内容|场地|顺序|时长)(?:不变|照旧|还在原来的地方|还是原来的))?[。！!]?)')


def calendar(editor,s):
    m=DIARY.fullmatch(s)
    if (not m or META_NOUN.search(EVENT_NOUN.sub('',m['what'])) or WEEKDAY.search(m['what']) or
            bool(m['act'])!=m['verb'].endswith('说') or
            re.search('上周|下周|这周|本周|上个|下个|明年|去年|年前|年后|他人|暂停|原话|转述|练习说',m['what'])):
        return
    days=[m[k] for k in ('old','mid','day')]
    if len({k[-1].replace('天','日')for k in days})!=3 or not safe(s):
        return
    final=m['new']
    result=m['what']+final+m['rest']
    # The entire three-way turn can be hard for a single-pair model.
    # A complete endpoint must be found. If its confidence is low,
    # also check both successive edges and their composition locally.
    local=[]
    for key in ('revision','spoken'):
        f=frame.predict(editor,s,key)
        if not f or f.strength<-.27 or f.new!=final or f.rest!=m['rest']:
            continue
        if f.prob>=.955 and (days[0] in f.old or days[1] in f.old):
            return result,f.prob,'confirmedDay'
        if m['act'] or f.prob<.40 or m['change']!=final[:-len(days[-1])]:
            continue
        lead=m['what']+m['verb']
        for i,j in ((0,1),(1,2),(0,2)):
            a,b=days[i],days[j]
            p=localized(editor,lead+a+'，'+m['change']+b+'。',a,b,lead)
            if not p:
                break
            local.append(p)
        else:
            return result,min(local),'verifiedDays'


TRIP=re.compile(r'(咱们|我们|我俩|咱俩|咱|我)('+DAY+r')(去[一-鿿]{1,8})吧')
FOLLOW=re.compile(r'(?:'+BREAK+r'(?:(?:[上中下]午|早上|早晨|晚上|傍晚|清早|中午|晚点|早点|一起|一块儿?|'
                  +N+r'点)(?:'+N+r'点(?:半)?)?(?:见面?|碰面|集合|出发|出门|回来|回家|过去|走|到齐)))?[。！!]?')
WHY=re.compile(r'(?:天气)?预报说(?:会|有|要)?(?:下[雨雪]|刮风|大[雨雪]|[雨雪])|'
               r'[一-鿿]{0,8}?(?:太[热滑晒挤冷大晚暗早远小慢多少贵累高低差吵重]了?|人多了?|满了|坏了|'
               r'卖完了|哑了|下雨了|太堵了?|封路了|起雾了|在施工|没票了|关门了|不开门|太忙了|太麻烦了?)')
DOUBT=re.compile(r'要是|要不|万一|条件|只是|如果|假如|可能|若|[想说也她他你我咱几又听还要别等该都换改不没谁]|'
                 r'领导|正在学|待定|来回|取消|另外|同事|隔壁|替代|本来|玩笑|以后|再看|感觉|示范|好像|大概|原来|两边|后面|之类')
ACTIVITY=re.compile(r'去[一-鿿]{1,9}')


def shared_date(editor,s,m,head):
    """Retain the shared actor and date even when one model puts the
    date inside the withdrawn action. Keep the entire reason and tail.
    """
    who,when,old=head.groups()
    prior,why,answer,rest=m.groups()
    if (not answer.startswith('还是去') or not ACTIVITY.fullmatch(answer[2:]) or
            not FOLLOW.fullmatch(rest) or not WHY.fullmatch(why) or
            DOUBT.search(why.replace('预报说','预报').replace('要下','下')) or
            DOUBT.search(old+answer[2:]) or
            re.search(DAY+'|改天|到时|平时|这次|另一天|两次|经常|顺便|先去|后来|可能|昨天|[年月日周]',old+why+answer[2:]) or
            not action_pair(old,answer[2:]) or not safe(s.replace('算了','',1))):
        return
    for k in ('revision','spoken'):
        f=frame.predict(editor,s,k)
        if (f and f.prob>=.98 and f.strength>-.19 and f.new==answer[2:] and
                f.prior in (who,who+when) and f.rest==rest and
                f.event.strip(P)==why and f.link.strip(P)=='还是' and old in f.old):
            return why+'，'+who+when+answer+rest,f.prob,'sharedDate'


def parallel(editor,s,m,head):
    """The date of a different item was explicitly left unchanged."""
    topic,when,action=head.groups()
    prior,why,answer,rest=m.groups()
    newer=re.fullmatch('('+DAY+r')(?:单独|先|提前)'+re.escape(action),answer)
    same=re.fullmatch(BREAK+r'([一-鿿]{2,8})还是'+re.escape(when+action)+r'[。！!]?',rest)
    if (not newer or not same or not re.fullmatch(r'(?:怕|担心)[一-鿿]{1,10}',why) or
            re.search(r'如果|要是|可能|[说让请听若你咱他她我或]|别的|其他|不想|等一下|万一|别再|也许|改成',why) or
            frame.equivalent_time(when,newer[1]) or not safe(s.replace('算了','',1)) or
            topic in same[1] or same[1]in topic or META_NOUN.search(topic+same[1]+action) or
            not re.fullmatch(r'(?:[做擦洗贴缝浇摘扫换铺印挂织晒收修带搬装取拆摆送移剪叠放选买拿烫切炒刷补涂画包编熨]|整理|清洗|打扫|搬走|放好|缝好|收拾|清理|修好|带走|挂好|收好|拿走|拿来|装好|晒干|洗好)',action)):
        return
    # Check the joint turn and its exact leading sub-utterance. The
    # unchanged item cannot be part of the predicted replacement span.
    for utterance,tail in ((s,rest),(s[:-len(rest)]+'。','。')):
        for key in ('revision','spoken'):
            f=frame.predict(editor,utterance,key)
            if (f and f.prob>=.93 and f.strength>-.2 and f.prior==topic and f.old==when+'再'+action
                    and why in f.event and f.new==answer and f.rest==tail):
                return why+'，'+topic+answer+rest,f.prob,'parallelTime'


def checked(s,result):
    if result and gate.valid(s,result[0]):
        y,p,mode=result
        return y,dict(explicitRevision=1,learnedRepair=1,roleCheck=1,
                      revisionConfidence=round(p,5),**{mode:1})
    return s,dict(revisionDeferred=1,keepRecord=1,unresolvedPlan=1)


def preview(editor,s):
    if not isinstance(s,str) or not 10<=len(s)<=94:
        return
    # Take responsibility for the whole construction, including any
    # ambiguous variants. Never fall back to a partial deletion.
    if len(RESCHEDULE.findall(s))>=2 and '也不' in s:
        return checked(s,calendar(editor,s))
    if (len(MEASURE.findall(s))>=2 and len(re.findall(N+DIST,s))>=3 and
            re.search(r'错了?|不对|[哦啊]不|口误|改[为成]',s)):
        return checked(s,dimensions(editor,s))
    if '算了' in s:
        first=re.split(BREAK,s,maxsplit=1)[0]
        head=TIMED.fullmatch(first) or CHOICE.fullmatch(first)
        if head and re.match(CHANGE,s[len(first):]):
            if (m:=PLAN.fullmatch(s)) and m['prior']==first:
                if (trip:=TRIP.fullmatch(first)) and m['answer'].startswith('还是去'):
                    return checked(s,shared_date(editor,s,m,trip))
                if head.re is TIMED and re.search('单独|提前|先',m['answer']):
                    return checked(s,parallel(editor,s,m,head))
            return checked(s,reschedule(editor,s,head))
    if len(COUNT.findall(s))>=4 and CUE.search(s):
        start=re.split(BREAK,s,maxsplit=1)[0]
        if not QUANTITY.fullmatch(start):
            return
        end=END.search(s)[1]
        body=s[:-1] if end else s
        # "块" can also indicate money. Exclude physical counts
        # only for concrete fabrication/placement, never for prices.
        guarded=re.sub(r'([裁做挂贴钉铺装拆切拼])('+N+r')块(?=[，,。；;、 ！!]|$)',r'\1\2件',s)
        if not safe(guarded) or re.search(r'[？?…\n]|[另或]|不确定|大约|暂时|估计|可能|左右|至少|最多|好像|核实|确认',s):
            return checked(s,None)
        if len(CUE.findall(s))>1 and '我' not in s and not re.search('错|口误',s):
            return
        return checked(s,list_change(editor,body,end) or separated(editor,body,end))

