"""Surface agreement for a shared head noun and an unambiguous classifier.

A number is never generated or absorbed by this module. Grammatical
agreement may change just a classifier after an explicit retraction.
A classifier may also veto an otherwise attractive homophone.
"""
import re

# Only head nouns with a well-defined counting form. We do not try to
# choose a classifier for products sold by weight or in batches.
FORMS={
    '顶':'帽子|草帽|礼帽|鸭舌帽|遮阳帽|安全帽|头盔|帐篷',
    '把':'雨伞|阳伞|折叠伞|剪刀|钥匙|菜刀|梳子|椅子|扇子|小提琴|吉他|牙刷|勺子|锁头',
    '双':'鞋子|球鞋|雨鞋|拖鞋|跑鞋|皮鞋|袜子|手套|筷子',
    '件':'上衣|大衣|外套|衬衫|衬衣|毛衣|风衣|卫衣|夹克|背心|衣服|西服',
    '条':'围巾|裤子|裙子|领带|腰带|手帕|毛巾|手链|项链|围裙|被子|浴巾|皮带|绳子',
    '本':'字典|词典|手册|杂志|笔记本|绘本|课本|画册|练习册|教材|日记本|书本',
    '张':'票据|名片|照片|明信片|海报|证书|银行卡|优惠券|电影票|门票|车票|机票|船票|床单|清单|桌子',
    '辆':'电动车|自行车|公交车|汽车|摩托车|出租车|三轮车|大巴车|面包车|卡车',
    '台':'电视机|电视|洗衣机|电脑|打印机|显示器|投影仪|扫描仪|复印机|冰箱|风扇|空调',
    '部':'手机|电话|相机|电影|影片|动画片|小说|纪录片|电视剧',
    '支':'钢笔|铅笔|水笔|圆珠笔|毛笔|画笔|签字笔|记号笔|口红|笛子',
    '只':'手表|闹钟|杯子|箱子|手提包|钱包|盒子|纸箱|书包|袋子|背包|水壶',
    '幅':'油画|插画|壁画|国画|肖像画|画作|水彩画|挂画|对联',
    '根':'电线|网线|导线|电缆|绳索|铁丝|木棍|数据线',
    '副':'墨镜|眼镜|耳机|护目镜|扑克牌|手铐|棋子'}
END=re.compile('(?:'+'|'.join('(?P<G'+str(k)+'>'+v+')'for k,v in enumerate(FORMS.values()))+')$')
ORDER=tuple(FORMS)
COUNT=re.compile('([那这]|[一二两三四五六七八九十零〇0-9]{1,3})(['+''.join(ORDER)+'])$')
SIMPLE=re.compile(r'^(?:[红黄蓝绿黑白灰粉紫金银棕橙青深浅亮藏珊瑚宝玫卡其米咖啡天湖墨海]{1,3}色?的?|[新旧大小长短厚薄]的?|[布皮纸木铁铜竹]制?的?)?$')


def form(name):
    m=END.search(name)
    if not m or not SIMPLE.fullmatch(name[:m.start()]):return
    return ORDER[int(m.lastgroup[1:])]


def agreement(prefix,former,last):
    m=COUNT.search(prefix)
    if not m or len(former)!=1:return prefix
    a,b=(form(t.rstrip('啊呀吧呢嘛哈'))for t in (former[0],last))
    if a is None and b is None:return prefix
    if a is None or b is None:
        return prefix if a==b or b==m[2] else None
    if m[2]!=a:return
    if a==b:return prefix
    # A pair, a single item, a set and a package carry different counts.
    # Do not convert a numeric expression or change a number of objects.
    if m[1]not in '这那' or len(m[1])!=1 or a in '双副' or b in '双副':return
    if not re.search('找|拿|给|买|放|要|留|送|带|收|试|借|选|取|挑|穿|带上|看|帮|用|还',prefix[-9:]):return
    if re.search('每|第|各|好几|只要|[0-9一二两三四五六七八九十]'+m[1],prefix[-6:]):return
    return prefix[:-1]+b


DAY=re.compile(r'(?P<day>今天|明天|昨天|后天|前天|[今明昨])(?P<when>清晨|早晨|早上|上午|中午|下午|傍晚|晚上|早|晚|夜)')
PERIOD=re.compile(r'(?:早上|上午|中午|下午|晚上|清晨|早晨|傍晚)')
CALENDAR=re.compile(r'周[一二三四五六日末]|星期.|礼拜.|[今明昨]年|[上下本]月|(?:[一二两三四五六七八九十0-9]{1,3})[号年月日]|[今明昨后前]天|[今明昨][晚早夜]|刚才|之前|过两天|下次|隔天|这次|那天')


def day_phrase(prefix,old,new,suffix):
    """A same-action time-of-day repair retains the independent date."""
    if not (f:=DAY.match(old)) or not (s:=PERIOD.match(new)):return new
    if (CALENDAR.search(prefix+suffix) or not old[f.end():] or old[f.end():]!=new[s.end():]
            or not re.fullmatch(r'[一-鿿]{1,7}',new[s.end():])):return
    day=f['day']
    if len(day)==1:day+='天'
    return day+new


# Closed sets of *grammatical* head endings for a second, independent
# agreement signal. Never use a count as the sole spelling cue.
HEADS={'只':'袋杯碗盒桶瓶壶盏盆箱包盘猫狗兔鸟鸭鸡鹅虾蟹蝉羊钟铃',
       '条':'带绳线链巾裤裙路河街鱼船',
       '卷':'带纸膜线布帘',
       '根':'带绳线棒柱梁针管香笔',
       '把':'刀剪钳伞锁尺叉梳椅枪剑勺琴扇斧',
       '辆':'车','本':'书册刊志','双':'鞋袜筷','顶':'帽','张':'图纸票卡床桌表画单',
       '台':'机仪器表','部':'机剧片','片':'纸叶膜瓦地','棵':'树草花苗','颗':'糖药珠星钻牙豆',
       '座':'桥山塔楼庙钟城岛','支':'笔枪笛曲箭队','封':'信函','套':'书房卷题图'}
QUANTITY='(?:[那这每几]|[一二两三四五六七八九十百零〇]{1,4})'
AFTER=re.compile('^(?:(?:请|再|还|要|给|拿|取|找|递|来|买|送|我|带|领|用|留|有|剩|加|多){0,5})'+QUANTITY+'(['+''.join(HEADS)+'])(?=了|吧|吗|就|啊|呢|哈|嘛|[，。；！？,.!?]|$)')
BEFORE=re.compile(QUANTITY+'(['+''.join(HEADS)+'])$')


def classify(text,a,b,x,y):
    if not 3<=b-a<=11 or x==y:return 0
    signals=[]
    for m in (BEFORE.search(text[max(0,a-6):a]),AFTER.search(text[b:b+14])):
        if not m:continue
        heads=HEADS[m[1]]
        if (x in heads)!=(y in heads):signals.append(1 if y in heads else -1)
    return signals[0]if len(set(signals))==1 else 0
