"""Speaker attribution, competing choices and preserved predicate arguments.

For explicit, optional self-repair only. A grammatically valid replacement
can still change who spoke or turn two alternatives into a promise.
"""
import re

# A quoted sentence may arrive without quote marks in a speech transcript.
REPORTER=re.compile(
    r'(?:他|她|别人|大家|同桌|同学|同事|对方|有人|外婆|外公|师傅|师父|'
    r'主持人|邻居|同伴|店家|店员|客服|客人|家里人|[小老大阿][一-鿿]|'
    r'[一-鿿]{1,4}(?:师|员|长|哥|姐|弟|妹|姨|总|先生|女士|朋友|教练|主管))'
    r'(?:原本|原来|亲口|一[一-鿿]{1,4}就|在[一-鿿]{1,5}|刚才?|刚刚|跟我|给我|告诉我|对我|上周|昨天|先|后来|然后|曾经|还|又|也|自己){0,3}'
    r'(?:说(?!反|错|岔|混)|喊|讲(?!反|错)|回答|念道|念了|提议|叮嘱|要求|问|纠正)|'
    r'(?:我|你|他|她|有人)(?:刚刚|刚才|刚|当时|好像|似乎)?(?:听到|听见|听清楚是|听错|没听清|听起来|念的|朗读|读的|复述)|'
    r'(?:话里|电话里|录音|语音|留言|广播|视频|台本|对白|台词|小说|段子|报纸|牌子|歌词|稿子|书里|新闻|故事|短信|消息|屏幕|题目|文案|课文|原文)'
    r'(?:中|里|里面|上|上面|当中|稿|的内容|内容)?(?:写|说|讲|提到|要求|念|读|听到|是|有一|那句)|'
    r'(?:他|她|别人|大家|你|对方|之前|上次|刚才|周[一二三四五六日]|上周|昨天|当时)(?:上周|刚刚|之前|刚才|刚|昨天|上次)?说的(?:话|[，。；,;！?!？]|$)|'
    r'(?:复述|照读|转述|转告|重述|朗读|反例|举例|语病|试话筒|说了句|来了一句|讲过一句|字面意思|我说不对|不对(?:劲|称|付|外|内|人|应|象|事|吗|呀|吧))')
COPY=re.compile(r'(?:一[个句]?[字词]|一[个句]?标点|停顿|原[话文句稿]|口误|改口|前面说的|最开始|前面那句|先说的)'
                r'.{0,8}(?:也?别|不[动要许能改]|记下|记着|照抄|留下|留着|照录|保留|写下|写出来|照打)|'
                r'照(?:我|你|他|她)(?:说|讲|念|读)的|(?:别|不要|不可).{0,5}(?:漏掉|改字|合并|省掉|省略|丢了|动原)|'
                r'(?:两[个种句款样项]?|前后|这些)(?:方案|说法|选项|想法|句子|版本|时间|答案|地方)?(?:我|你|都|也|全){0,3}'
                r'(?:留|记|保存|写|保留|要|打出|放着)|(?:留|记|存|写).{0,3}两[个种句款样项](?:说法|方案|选项|答案|版本|地方)')
UNSETTLED=re.compile(
    r'(?:尚|还|仍)?(?:有待|得再|还要再|还要|还得|得先|还没|需要再|还需要|要再|再去|先去|再找人)'
    r'(?:等|问|核实|确认|商量|核对|决定|考虑|想想|查|看看|看情况|看大家)|'
    r'(?:备选|投票|没准|不好说|说不准|不知道|没把握|还不一定|不敢确定|不好定|没法定|待核|待定|等回复|'
    r'猜的|猜测|没听清|没弄清|看.{0,5}意见|别当真|没说好|不作数|都不行|回头再|也不行了|可能.{0,8}才对|'
    r'再考虑|还要考虑|等[一-鿿]{0,6}(?:回复|答复|确定|意见|消息|再说|通知|决定)(?![，。；,;](?:确定|确认|最终|最后|就定|才知道|决定))|还没.{0,5}好)|'
    r'(?:能|能不能|看能否|是不是|谁|哪个|有没|怎么|什么|还要|如何|对不对|我想问)[^，,。；;]{0,16}[？?]|'
    r'(?:吗|怎么说|行不行|可以不|你说呢|你看呢|好不好|对吧|对不对)[？?。!！]?$|'
    r'(?:这个|那个|前面|后面|前一个|后一个)也不行[。！!？?]?$')
DENY=re.compile(r'(?:正面|背面|说法|想法|做法|算法|方法|答案|方向|条件|步骤|顺序|数据|信息|结果|地址|时间|数字|号码|内容|选项)'
                r'(?:上|里|的)?不对[，,。；;].{0,12}(?:才是|才对|没错|正确)|'
                r'[^，,。；;]不对[，,。；;][一-鿿]{1,12}(?:才对|才是|是对的|就对了)|'
                r'不是(?![，,。；;？！!? ]|[我你他说]说错|我记错|我口误)[一-鿿]{1,12}(?:吧|吗)?[。；;！!？?]?$')
SEPARATOR=r'[，,。；;！! ]+'
CUE=re.compile(SEPARATOR+r'(?:[哦啊嗯哎呀呃唉诶欸]+(?:'+SEPARATOR+r')?)?'
               r'(?:不对|不|不是|我?(?:刚才|刚刚)?(?:说|记|讲|写|念)错了|我?口误|换成|改成|更正)'
               +SEPARATOR+r'(?:(?:应该|换成|改成)?是|改成|换成)?')
ACTION=r'(?:开会|签到|打球|游泳|吃饭|干活|工作|写字|剪辑|唱歌|领队|带队|拍照|拍摄|录像|照相|做饭|点菜|买菜|送货|开车|接人|代班|看店|整理|核对|主持|发言|帮忙|做记录|讲课|讲解|上台|检查|值班|排练)'
TRAVEL=r'(?:火车|动车|高铁|大巴|大巴车|长途车|客车|公交车?|地铁|出租车|单车|自行车|电动车|轮船|汽车|飞机|小巴|快车|慢车|缆车|巴士|摩托车|轻轨|班车)'
SITES=r'(?:走道|过道|前台|柜台|楼梯|吧台|收银台|窗户|门口|入口|出口|门厅|大厅|客厅|卧室|车库|店门|书桌|沙发|货架|冰箱|桌子|书架|厨房|餐桌|床头|椅子|电梯|舞台|花坛|车站|路口)'
SEATS=r'(?:靠窗|靠边|靠走道|靠过道|靠门|靠里面|靠外面|靠墙|中间|前排|后排|第一排|最里面|外侧|内侧)'
FOOD=r'(?:馒头|面包|粥|小米粥|蛋糕|牛奶|豆浆|三明治|包子|油条|鸡蛋|稀饭|米饭|面条|饺子|咖啡|果汁|红茶|绿茶|凉粉|春卷|燕麦|酸奶|奶茶|酥饼|吐司|烧饼|煎饼)'
# Slot form (predicate, replaceable argument, unchanged dependent).
# Only copy an elided phrase when its syntactic owner is unique on both sides.
SLOTS=[
    (r'(?:找|叫|让|约|接|请|喊|麻烦|安排|带|跟|和|由)',r'(?:小|老|阿)[一-鿿]',ACTION),
    (r'(?:坐|乘坐|乘|改坐|搭|搭乘)',TRAVEL,r'(?:去|到|往|离开|回|赶往)[一-鿿]{1,6}'),
    (r'(?:在|到|靠着|去|摆在|挪到)',SITES,r'(?:旁边|右边|左边|边上|前面|上面|后边|后面|对面|侧面|左侧|右侧|里面|附近)'),
    (r'(?:坐|订|要|选|找|留|想要|换到|挑|选个|选了|买|预约|约)',SEATS,r'的(?:位子|座位|位置|房间|铺位|桌子|床位|座|票)'),
    (r'(?:吃|要|喝|带|点|买|准备|选|换成|做)',FOOD,r'(?:配|搭配|配上|搭)'+FOOD)]
SLOTS=[(re.compile('('+pred+')('+term+')('+noun+')?$'),re.compile('('+term+')(的)?('+noun+')?')) for pred,term,noun in SLOTS]


CONDITIONAL_ACTOR=re.compile(r'(?:如果|要是|假如|万一|除非|只要|倘若|若是|只有)(?:[他她]|对方|本人|那位|人家)(?:们)?')
NICKNAME=re.compile(r'(?:[小老阿][一-鿿]|[一-鿿](?:总|师傅|老师|女士|先生|经理|同学|同事))')


def protected(text):
    if CONDITIONAL_ACTOR.search(text) and len(set(NICKNAME.findall(text)))>1:
        return True
    return bool(REPORTER.search(text) or COPY.search(text) or UNSETTLED.search(text) or DENY.search(text))


def anchor(text):
    """Exact, one-cue ellipsis with a typed shared argument. Never rewrite a person by guessing."""
    match=list(CUE.finditer(text))
    if len(match)!=1 or len(text)>90 or re.search(
            '别|不许|不准|不是[^，。；,; ]|可能|不要|没|禁止|暂时|先不|如果|也要|另|和他|或者|对方|'
            r'再说|还是|算了|等等|下一|另外|只是|并且|一起|或者|前面|那个|两个都|[?？:：\n]',text):
        return
    m=match[0]
    left=text[:m.start()]
    after=text[m.end():]
    key=re.match(r'[一-鿿]{2,16}',after)
    if not key or not re.fullmatch(r'[，,。！!；; ]*',after[key.end():]):
        return
    # Retain a tentative particle when both colors are explicit modifiers.
    a=re.search(r'((?:刷|涂|漆|印|染|设|改|换|调)成)([一-鿿]{1,3}色)(吧|呀|啊)$',left)
    if a and re.fullmatch(r'[一-鿿]{1,3}色',key[0]) and a[2]!=key[0] and not re.search(
            '不|没|别|也|先|可能|还是|就是|直接|或者|同时|条件|等|[，,。；;]',left):
        return left[:a.start(2)]+key[0]+a[3]+after[key.end():]
    for old,new in SLOTS:
        a=old.search(left)
        b=new.fullmatch(key[0])
        if not a or not b or a[2]==b[1] or not (a[3] or b[3]) or (a[3] and b[3] and a[3]!=b[3]):
            continue
        carry=a[3] or b[3]
        if (b[2] and not carry.startswith('的') or b[1] in left or a[2] in carry or
                a[2] in left[:a.start()] or b[1] in carry or
                re.search('告诉|代替|先前|跟着|来自|不是|又|已经|说|想起|听说|习惯|原来|再|也|或者|[，,。;；]',left[:a.start()])):
            continue
        return left[:a.start(2)]+b[1]+carry+after[key.end():]


def keep(text,out):
    """Veto remnants of the first predicate when the final clause changes its conditions."""
    if not out:
        return False
    for m in re.finditer(r'等[一-鿿]{1,9}再(?:趁|等|在[^，,。；;]{0,5}(?:前|之前))|'
                         r'(?:门|窗|路|屋|位|间|里|边|墙|厅|台|车|道|板)(?:往|朝)[内外左右里前后]开|'
                         r'(?:在|去|到|放|把|从|交给)[一-鿿]{1,6}太(?:高|小|窄|挤|重|轻|冷|热|早|晚|长|短|大|深|远|近|宽)'
                         r'|(?:条|根|双|辆|只)[一-鿿]{0,3}(?:帽子|杯子|眼镜|大衣|外套|裙子)|'
                         r'(?:走|乘|搭|坐|上|往|到|用|找|让|给|约|接|请|叫|替)(?:走|的|在|往|趁)(?:[小老阿][一-鿿]|前台|柜台)',out):
        if m[0] not in text:
            return False
    if any(z[0] not in text for z in re.finditer(
            r'(?:把|在|到|放在|摆在|站在)[一-鿿]{0,6}(?:往|朝)[内外左右里前后](?:开|关|走)(?=[，,。；;])',out)):
        return False
    for a,b in (('趁热','凉了再'),('趁凉','热了再'),('趁早','晚点再')):
        if a in out and b in out and not any(a in p and b in p for p in re.split(SEPARATOR,text)):
            return False
    return True
