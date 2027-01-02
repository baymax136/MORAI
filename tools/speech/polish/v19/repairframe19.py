"""Resolve a retraced slot inside an otherwise intact spontaneous utterance.

Optional revision preview only. The trained head localizes both mentions.
A second, independent test checks their syntactic relation. The output
always comes from a bounded deletion or a single relocation of an existing
span. There is no vocabulary completion, arithmetic or unit conversion.
"""
from dataclasses import dataclass
import re
import numpy as np
from spans19 import positions
import revise19 as rev
import across19

P='，,。；;！!?？ 、'
START=re.compile(r'嗯|呃|啊|哦|诶|哎|不不|不是|不对|说错|说反|口误|讲错|我是说|我指的')
PROTECTED=re.compile(
    r'两句|我听到|你听到|听见|有人|你说|还要问|等确认|我猜|我听说|(?:对方|别人|人家|他们|他|她|客户|领导|经理|同事|朋友|老师|上司|主任|组长|同学)(?:又|刚|在|当时|刚才|以前|也|还|坚持|之前){0,3}(?:说|讲|要求|叫|希望|表示|提议)|'
    r'他那边|改动|含义|各自|自称|按照原话|不要整理|修改痕迹|原始|保留|不要省|别删|不删|都写|都要|都可以|各位发言|'
    r'发言人|那不是|据说|有人说|想问下|你觉得|本来以为|我不是要|不是让|我没说|前后|改错|照着|两次|撤回|作废|要不要|'
    r'假如|未定|或者是?选|好像|要么|可能是|也许|不同意|猜的|看情况|算了|还是不|有可能|不确定|别改|不要改|不同的|'
    r'算不算|是不是|还没|先别|还要看|纠结|还不清楚|[甲乙丙丁][说答问]|录音|照念|留言|比方|重读|强调|听懂|词语|句子|内容|'
    r'拒绝|禁止|约定|合同|病历|用药|手术|保险|申报|编号|号码|账号|账户|删除|收费|转出|转给|费用|退款|预算|收钱|买单|支付给|付款|报价|元钱|万块|万元|块钱|身份证|验证码|发票|收件')
DANGER=re.compile(r'[:：@\n%￥$#0-9]|(?:零|[一二三四五六七八九十两])(?:百|千|万|亿)|医院|住址|工作证|交易|下单|金额|投资|密码|车牌|品牌名|姓名|签字|协议|违约|请款|'
                  r'指令|执行|必须|不许|取消|安全|买入|卖出|发送|关机|开启|关掉|重启|批准|签署|药|剂量|服用|血压|药方|药品')
HALT=re.compile(r'又错|也不对|说反了|我说错|等等|不行|不用|先别|打住|还得|没决定|可能吧|不要|不太对|先等|先不|算了|也别|还没定|或者|其实是|之前的|那是|开玩笑|随便|举个|比方|错了|不一定|备选|倾向|另一|其他组|另一个|商量|的话再|还是说|我也没|我还没|要不要|改成|改回|换成|先按|不改|能不能')
HARD=re.compile(r'不对|我?(?:刚才|刚刚|刚)?(?:说|记|讲|弄|报|念)(?:混|错|反|岔)了?|口误|不要前面|重新说')
EXCLAMATION=re.compile(r'^(?:(?:啊|哎|诶|哦|呃|嗯|欸|那个|然后)){0,4}(?:不对|不不|不|不是|不是不是|不是应该是|我说错了|说错了|我记错了|我记混了|我讲错了|我说反了|口误)(?:是|应该是|我是说)?$')
CLOCKS=(
    '前年 去年 今年 明年 后年'.split(),'前天 昨天 今天 明天 后天 大后天'.split(),
    '昨晚 今晚 明晚'.split(),'昨天晚上 今天晚上 明天晚上'.split(),
    '上个月 这个月 下个月'.split(),'上个季度 这个季度 下个季度'.split(),
    '上个学期 这个学期 下个学期'.split(),'上周 本周 这周 下周'.split(),
    '上周末 这周末 下周末'.split(),'上午 下午 傍晚 早上 晚上 中午 凌晨'.split())
PAIR_NEG=re.compile(r'不太|不算|并不|也不|没有|没那么|不怎么|不够|并非|不是很|不')
INVERSE=(('快','慢'),('贵','便宜'),('高','低'),('近','远'),('轻','重'),('强','弱'),('好','差'),('短','长'),
         ('复杂','简单'),('清楚','模糊'),('方便','麻烦'),('多','少'),('热','冷'),('容易','难'),('大','小'),('深','浅'))
NEVER=re.compile(r'不能|没法|不太会|无法|不会|不愿意|没能|不懂得')
ROLE=re.compile(r'这(?:个|款|套|台|种|一款)|那(?:个|款|套|台|种|一款)')
PRODUCT=re.compile(r'功能|系统|速度|性能|版本|型号|操作|软件|手机|按钮|页面|界面|显示|程序|牌子|品牌|设备|机器|屏幕|相机|鞋子|颜色|外形')
QUESTION=re.compile('有没有|是否|会不会|能不能|想不想|什么时候|为什么|在哪里|什么情况下|如何|哪一个|怎样')
LIMIT=re.compile('(?:也|就|都|应该)?(?:可以|不错|合适|比较合适|挺好的|没问题|不错的|还行|能用|合适的|还不错)$')
CUT=re.compile('[，,。！!?？；; 、]+')


@dataclass(frozen=True)
class Frame:
    prior:str
    old:str
    event:str
    link:str
    new:str
    rest:str
    prob:float
    strength:float

    def trim(self):
        return self.prior+self.new+self.event+self.rest


def predict(editor,text,task='revision'):
    scores=editor.score(task,text)
    if not np.isfinite(scores).all():
        return
    kind,_,ptr,_=positions('revision',scores)
    p,e,q,u,v=map(int,ptr.argmax(0))
    top=ptr.max(0)
    if (not 0<=p<e<=q<u<v<=len(text) or min(top)<-1.45 or top.mean()<-.31 or
            e-p>30 or v-u>32 or q-e>18 or u-q>40 or text[p] in P or text[u] in P):
        return
    return Frame(text[:p],text[p:e],text[e:q],text[q:u],text[u:v],text[v:],
                 float(np.exp(kind[1+int(e!=q)])),float(top.mean()))


def compact(x):
    return CUT.sub('',x)


def equivalent_time(a,b):
    return a==b or {a,b}=={'这周','本周'}


def timing(f):
    if (not f.event or not HARD.search(f.link) or not EXCLAMATION.fullmatch(compact(f.link))
            or equivalent_time(f.old,f.new) or not any(f.old in g and f.new in g for g in CLOCKS)
            or re.search(r'至|或者|(?:从|等|直到|早在|只有)$',f.prior[-3:])
            or not re.fullmatch('[一-鿿]{2,16}',f.event)
            or re.search('不是|相反|错|没|不|否则|或者|原来|另|以前|之前|以后|之后|最近|分别|一半|而是|现在|还是|假如|不会|才会|还要',f.event)
            or any(w in f.event for t in CLOCKS for w in t)
            or re.search(r'^(?:是|还有|改|不|而|才是|另外|也是|要|有|没有|会|还|我|他|她|你(?!知道))',f.rest.lstrip(P))):
        return False
    if f.rest and f.rest[0] not in P:
        return False
    return f.prob>.94


def measured(f):
    """A repeated, unit-matched answer after an explicit slip."""
    if (not HARD.search(f.link) or not EXCLAMATION.fullmatch(compact(f.link))
            or f.prob<.985 or f.strength<-.1 or
            not re.fullmatch(r'(?:的样子|那会儿|那个时候|的时候|上下|左右|前后|上下浮动)[啊哦呀呢嘛吧哈]?',f.event)):
        return False
    units=re.compile('([零一二三四五六七八九十两]{1,4})(岁|天|年级|小时|个月|周|分钟|年)')
    a,b=units.fullmatch(f.old),units.fullmatch(f.new)
    if not a or not b or a[2]!=b[2] or a[1]==b[1]:
        return False
    if not re.match('[，,。](?:就|就是|那|应该|还是|然后|也就是|从|按|大概|是|在){0,3}'+re.escape(f.new)+
                    '(?:开始|算起|的样子|左右|上下|那年|那会|的时候|起|[。，])',f.rest):
        return False
    if re.search(r'不对|前后两|分别|有的|起码|至少|不要|以上|以下|可能|不少于|加上|超过|小于|大于|未满|最多',f.prior+f.rest):
        return False
    return f.old not in f.rest


def split_count(f):
    """A first interrupted count is resolved by two explicit sub-items."""
    if f.event or f.old!='一个' or not re.fullmatch('呃+|嗯+|啊+|哦不|哎不',compact(f.link)):
        return
    if not re.search(r'安排|准备|需要|申请|分到|分配|预留|一共要|派出|请来|留出|要有|打算找',f.prior[-8:]):
        return
    after=f.new+f.rest
    m=re.fullmatch(r'(两个(?:人|同学|师傅|代表|小组|队员|名额|老师|助手|工人|工作人员)?)[，,、 ]+一个([一-鿿]{1,7}?)[，,、 ]*一个([一-鿿]{1,8}?)([啊哈呢呀嘛]?[。！!]?|[，。].*)',after)
    if not m or m[2]==m[3] or '一个' in m[4] or re.search(r'至少|看情况|原来|两个都|不|没|[三四五六七八九十]|还要|另外|是吧|可能|而不是|每人',after):
        return
    if f.prob<.89 or not f.new.startswith('两个'):
        return
    return f.prior+after


def negative(f):
    """A predicate is corrected. Never move, weaken, or silently invert its negation."""
    if f.event or f.prob<.91:
        return
    cue=compact(f.link)
    if (m:=NEVER.match(f.old)) and re.fullmatch('[一-鿿]{2,4}',f.old[m.end():]):
        word=m[0]
        # The rejected action is spoken twice. The same negative modal
        # is mandatory on both sides, and all subordinate clauses remain.
        if (not re.fullmatch(r'(?:[呃啊哦嗯哎]){0,3}不是'+re.escape(f.old)+'(?:嘛|啊|了)?(?:而是|是|应该是)',cue)
                or not (f.new+f.rest).startswith(word) or re.search('不能不|不能够不|不得不|难道',f.prior+f.old+f.new+f.rest)
                or not re.match(re.escape(word)+r'[一-鿿]{2,}',f.new+f.rest)
                or f.old in f.new+f.rest):
            return
        return f.trim()
    m=PAIR_NEG.match(f.old)
    if m and f.new.startswith(m[0]) and (
            (f.old[m.end():],f.new[m.end():]) in INVERSE or
            (f.new[m.end():],f.old[m.end():]) in INVERSE):
        if (not (HARD.search(cue) or re.fullmatch(r'[呃啊哦嗯哎]{1,2}不',cue))
                or not EXCLAMATION.fullmatch(cue) or f.rest[:1] and f.rest[0] not in P
                or re.search(r'有的|有时|倒是|却|但|相比|一边|这里|那边|两者|双方|各自|[两三四五六七八九十]个',f.prior+f.rest)
                or not re.search('觉得|感觉|看起来|我想|我看|我说|应该|好像|说起来',f.prior)):
            return
        return f.trim()


def question(f):
    if f.event or '?' not in f.rest and '？' not in f.rest:
        return
    length=0
    for a,b in zip(f.old,f.new):
        if a!=b:
            break
        length+=1
    if not (5<=length<len(f.old) and length+2<=len(f.new) and QUESTION.search(f.new[:length])):
        return
    left=f.old[length:]
    if (not re.fullmatch('类似于?|相关的?|那个|这个|这类的?|以前的|原来那个|比较新的|前面那个|差不多的|比如说?',left)
            or not re.fullmatch(r'(?:呃|嗯|哎|不|哦){0,3}不是'+re.escape(left)+'(?:就是|我是问|应该是|我重新问)',compact(f.link))
            or not re.fullmatch('[？?][^？?]{0,26}',f.rest)
            or re.search(r'或者|还是|另外|都要|怎么理解|两个|举例|说对|分别|以及|也是|除了|要不要|能不能不',f.rest+f.prior)):
        return
    # Two copies of the full interrogative plus the repeated rejected
    # fragment are required even for a high class probability.
    if f.strength>-.16 and len(compact(f.old[:length]))>=5 and re.fullmatch('[一-鿿]{2,14}',f.new[length:]):
        return f.trim()


def item(f):
    if f.event or not EXCLAMATION.fullmatch(compact(f.link)) or f.prob<.935:
        return
    cue=compact(f.link)
    a=ROLE.match(f.old)
    if a and f.new.startswith(a[0]) and PRODUCT.search(f.prior+f.rest):
        x,y=f.old[a.end():],f.new[a.end():]
        if (x.casefold()!=y.casefold() and re.fullmatch('[一-鿿A-Za-z]{2,8}',x) and
                re.fullmatch('[一-鿿A-Za-z]{2,8}',y) and
                not re.search('我|你|他|她|同事|朋友|经理|老师|之前|本来|现在换|以后换|换成|和|还有|另外|都|对比|分别|两个',x+y)
                and re.search(r'我.{0,9}(?:用|测试|买|试|拿|选|看|挑|装|试用|戴|穿|体验|下载)(?:过|好|上|的|到|了){0,3}$',f.prior)
                and (HARD.search(cue) or re.fullmatch('[呃啊哦嗯哎诶]{1,2}不',cue) and f.link[-1] in P)
                and (not f.rest or f.rest[0]in P)
                and not re.search('不同|一起|两[种个款台]|各有|以前|原来|不如|换了|相反|更喜欢|都用|都选|改成|比较一下|我也|也买',f.prior+f.rest)):
            return f.trim()
    old=LIMIT.search(f.old)
    new=LIMIT.search(f.new)
    if (old and new and old[0]==new[0] and f.prob>=.975 and old.start()>=2 and new.start()>=2
            and len(f.old)<=10 and len(f.new)<=10 and re.fullmatch('[一-鿿]+',f.old+f.new)):
        a,b=f.old[:old.start()],f.new[:new.start()]
        if (not f.rest.lstrip(P+rev.FILL).startswith(b) or a in f.rest or b in f.prior or
                a in b or b in a or
                re.search(r'我|你|他|她|都|一起|可以选|或者|也要|不是|如果|还没|两种|那就|一个|两个|不限|无所谓|不选|讨论|还是|只能|名字|双方',a+b+f.rest) or
                not re.search('款|系列|风格|主题|图案|样子|这种|这个|那种|那款|类型|名字',f.rest[:12])):
            return
        if cue=='不' or HARD.search(cue) or re.fullmatch(r'[哦哎啊呃]不',cue):
            return f.trim()


def subject(f):
    if f.event or len(f.old)>12 or len(f.new)>16:
        return
    cue=compact(f.link)
    if (f.prob>=.91 and HARD.search(cue) and not re.search('没|别|你|他|她|我听|讲的|认为|应该不|不算|不能',cue)
            and re.fullmatch('(?:[嗯呃哎啊哦]|不|是|我|刚才|刚刚|说|讲|错|了|口误){2,11}',cue)):
        before=re.fullmatch('(?:有些|有的|每个|每家|一般|不少|部分|大部分|一些)([一-鿿]{2,5})',f.old)
        if before and re.fullmatch('(?:我们|咱们|这家|那家|这间|自己|这边的)?'+re.escape(before[1])+
            '(?:里|里的|的)?(?:一部分|有些|有的|很多|不少|个别|几个|好多)(?:人员|员工|职员|同事|成员|学生|同学|工人|老师|朋友|师傅|代表|客户|用户)',f.new):
            return f.trim()
    # Only collapse a disavowed noun in a first-person clarification.
    # Keep the affirmative utterance, including the rest of its predicate.
    if (f.strength>=-.22 and re.fullmatch('我是说的?|我指的是|我说的是|我是指',cue)
            and re.fullmatch('[一-鿿]{2,7}',f.old) and re.fullmatch('[一-鿿]{2,7}',f.new)
            and f.prior.endswith(('不是说','不是指','不是','不指')) and f.new!=f.old
            and f.rest.lstrip(P).startswith(f.new) and f.old not in f.rest
            and not re.search('什么|不是不|没|也|别|他们|她|本来|故意|就不|并不|只是|其他|而且|因为|如果|两[件种项]',f.old+f.new+f.rest)):
        m=re.fullmatch(r'((?:这个|那个|嗯|呃|哦|啊|我看|就是|[，,。 ]){0,5})我不是(?:说|指)(?:(?:这|那)个(?:还|也)?不是)?',f.prior)
        if m:
            return m[1]+f.link.lstrip(P)+f.new+f.rest


def repeated_range(f):
    if f.event or f.prob<.975 or len(f.link)>38:
        return
    months=r'(?:十[一二]?|[一二三四五六七八九])'
    frame=re.compile('('+months+')月?(?:到|至)('+months+')月(?:份)?')
    former=frame.fullmatch(f.old)
    final=frame.fullmatch(f.new)
    seq=frame.findall(f.link)
    if not former or not final or former[1]!=final[1] or former[2]==final[2] or seq!=[final.groups(),final.groups()]:
        return
    def number(s):
        return ('一 二 三 四 五 六 七 八 九 十 十一 十二'.split()).index(s)+1
    if number(final[2])<=number(final[1]) or number(former[2])<=number(former[1]):
        return
    # Both repetitions follow a restart, never a contrast. Suppress if the
    # intervening utterance has its own action, person or additional value.
    gap=compact(frame.sub('',f.link))
    if (len(gap)>19 or not re.fullmatch(r'(?:[啊哦呃嗯哈那好就是对又再]|一个|'+former[1]+')+(?:不是|不对|说错了)(?:好|[啊哦呃嗯哈那])*',gap)
            or re.search(r'或者|前一个|后一个|下一|另外|第二个|两个|不同|上一|轮流|而且|分别|一个是|他[们的]|方案|相比|和之前|上半年和|对比',f.prior+f.rest)):
        return
    return f.trim()


def apply(editor,s,prior):
    """Use a stricter fallback for previously deferred previews."""
    import projection19 as guard
    if (prior[0]!=s or not 9<=len(s)<=94 or not START.search(s)
            or guard.BOUND.search(s) or guard.REFUSED.search(s) or guard.REPORTED.search(s)
            or guard.UNCERTAIN.search(s) or guard.same_weekday(s)
            or any(r.search(s)for r in (rev.QUOTE,rev.SPEAKER,rev.KEEP,PROTECTED,DANGER,across19.RESET))
            or across19.invalid_time(s) or '\n' in s or '"' in s or '；' in s):
        return prior
    if not re.search(r'不|说错|记错|说反|口误|我是说|我指的是|一个[，,呃哦嗯]{1,4}两',s):
        return prior
    original=resolve(s,predict(editor,s),prior,guard)
    if original[0]!=s or 'spoken' not in getattr(getattr(editor,'heads',None),'text',{}):
        return original
    # The conversational factors may only fill a deferral. They never
    # displace an accepted repair or bypass the existing field guards.
    other=resolve(s,predict(editor,s,'spoken'),prior,guard)
    if other[0]!=s:
        return other[0],dict(other[1],spokenUpdate=1)
    return prior


def resolve(s,f,prior,guard):
    if not f or f.old==f.new or HALT.search(f.rest) or any(z in f.link for z in ('我听','别','要是','好像','不同','可能','不是要','没说','不算','他说','她说')):
        return prior
    if re.search(r'还没|等一下|什么时候|好不好|有时候|如果说|不是不|他叫|不同意|我问|他说|她说|请问|问你|这不是|之前的|你看呢|你说|比如|例如|假设|算了|讲过|不清楚|可能吧|谁知道',f.prior+f.rest):
        return prior
    if re.search('吗|吧[？?]|[？?]',f.new+f.rest) and not (QUESTION.search(f.new) or measured(f)):
        return prior
    if '或者' in s or '还是' in f.link or re.search('并非|并不|不是说(?!错了)|不是要',f.link):
        return prior
    if f.event and timing(f):
        item0=f.trim()
        label='timing'
    elif measured(f):
        item0=f.trim()
        label='measure'
    elif f.event:
        return prior
    else:
        targets=[(fn.__name__,v) for fn in (negative,question,item,split_count,subject,repeated_range) if (v:=fn(f))]
        if len(targets)!=1:
            return prior
        label,item0=targets[0]
    # All surviving text, including untouched clauses, is copied from the
    # input. A main predicate cannot vanish in a date-only correction.
    if (not item0 or len(item0)>=len(s) or len(item0)*3<len(s)
            or re.search(r'[，。]{2}|[。！][，、]',item0)
            or across19.invalid_time(item0) or guard.REFUSED.search(item0)):
        return prior
    if not f.event:
        remaining=iter(s)
        if not all(c in remaining for c in item0):
            return prior
    if any(s.count(word)>item0.count(word) for word in
           ('如果','要是','除非','只要','必须','不许','至少','最多','不得','不要','禁止','才能','否则','能否','并非')):
        return prior
    return item0,dict(explicitRevision=1,learnedRepair=1,spontaneous=1,
                      revisionConfidence=round(f.prob,5),revisionBoundary=round(f.strength,3),
                      **{'frame_'+label:1})
