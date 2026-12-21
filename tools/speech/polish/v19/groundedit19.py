"""Copy-based revision proposals for explicit, internally checkable repairs.

These proofs only apply to an opt-in preview. They never reformat a
number, infer an amount, execute an instruction or write to history.
The two independent taggers must agree on the withdrawal and new span.
A contradictory unit, magnitude, direction or second correction keeps
the full statement.
"""
import re
import turnrules19 as plan
import dialogrule19, reported19, respect19, nounedge19

DIGITS='零一二三四五六七八九'
NUM=r'(?:[1-9][0-9]{0,3}|[一二三四五六七八九两十百千零]{1,8})'
SLIP=r'(?P<change>少|漏|多)(?P<speak>说|报|写|念|读|算|打)了?(?:一?个)?零'
SHIFT=re.compile(SLIP)
BLOCK=re.compile(
    r'假定|不确定|我还在|转述|套用|念一遍|举例|假设|说的是|说过|要是|两条|两种|分别|对话|改回来|原始|录下|'
    r'录音|有可能|也许|大概|好像|或许|好比|估计|举个|说着玩|确认|等以后|先等等|只是假|暂时|看情况|听说|'
    r'这个不算|算了|作废|无效|还有待|改回|不一定|没想好|商量|反悔|只是说|同意|批准|听错|假话|参考|复述|'
    r'工地|施工|承重|药|急救|病人|火警|着火|停电|电压|接线|汽油|燃气|灭火|逃生|报警|压力|警报|危险|'
    r'保证金|欠|还钱|工资|报销|税|发票|合同|门锁|钥匙|保险|证件|银行卡|卡号|借款|签字|汇款|报价|下单|充电|'
    r'不算数|不要改|没决定|先别动|没有说|一字|不给改|不要做|原封|还要改|改了主意|另一种|另外|[？?，《》]的话|[?？\n\t@A-Za-z/%]')
RESUME=re.compile(r'改成|改为|不对|还是改|不行|作废|算错|记错|说错|少说|多说|说反|弄错|应该改|也不|取消|撤回|换成|另选|别动|但[是我他她]|我决定|等会|[嗯哦啊]不|等等|反悔|没有|别算|再想')
SIZE=re.compile(
    r'(?P<label>[一-鿿]{1,12}(?:长|宽|高|深|厚|直径|半径|间距|距离|周长|高度|长度|宽度|深度|厚度)(?:为|是|有)?)'
    r'(?P<first>(?P<x>'+NUM+r')(?P<unit>公分|厘米|毫米|分米|米))'
    r'(?P<detail>[，,](?:算上|加上|带上|包含|包括|连同|不算|不含|不包括|去掉)(?:了)?[一-鿿]{1,9})?'
    r'(?P<withdraw>[，,。][哎啊哦唔诶呀，,]{0,4}(?:我|我刚才|我刚刚|刚才|刚刚)?'+SLIP+r'[，,]?(?:应该是|实际是|得是|是|正确的是|准确的是|改成)?)'
    r'(?P<last>(?P<y>'+NUM+r')(?P=unit))(?P<tail>[，,。！].{0,32})?')
RATE=re.compile(
    r'(?P<prefix>[一-鿿，,]{1,17}?)(?P<first>(?P<basis>(?:一|每)(?:天|个小时|小时|节课|次|轮|周|个月|回|局|场|页|份|组)(?:补|加|算|计|给|记|做|看|读|写|练|印|分|扣|奖|安排|分配|需要)?)'
    r'(?P<a>'+NUM+r')(?P<suffix>分|页|本|次|份|张|条|分钟|小时|个|局|节|组)?)'
    r'(?P<withdraw>[，,。](?:我(?:撤|收)回刚才(?:那个|报的|说的)?数(?:字)?|刚才(?:那个|报的|说的)?数(?:字)?(?:不对|错了|记错了|说错了))[，,。]'
    r'(?:最新的|新的|改过的|正确的|现在的|最新)(?:标准|要求|规则|安排|数目|数量|计划|标准规定|规定|方案|算法)(?:是|为))'
    r'(?P<last>(?P=basis)(?P<b>'+NUM+r')(?(suffix)(?P=suffix)))'
    r'(?P<tail>[，,。][一-鿿]{1,7}(?:照旧|不改|不变|没变|不动|保持不变|还是一样))?[。！]?')
FACES=re.compile(
    r'(?P<subject>[一-鿿]{2,10}?)(?P<first>(?P<a>正面|背面|反面|左边|右边|内侧|外侧|里面|外面|上面|下面)(?P<action>喷|擦|洗|印|拍|熨|贴|涂|画|刷|写|盖)(?P<what>点水|一点水|水|一下|一遍|几下|一点|一层|一面|个照)?)'
    r'(?P<cue>[，,。][哎啊哦呃诶，,]{0,3}(?:刚才)?我(?:刚才)?(?:弄|搞|说|记|讲|看)反了[，,])'
    r'(?P<last>(?:只能|只许|只可以|只要|就)(?P=action)(?P<b>正面|背面|反面|左边|右边|内侧|外侧|里面|外面|上面|下面))'
    r'(?P<tail>[，,。](?P=a)(?:不能|不要|别|不许|不可以|千万别)(?P<prohibit>[一-鿿]{1,6})(?:[，,。！].*)?)')
MIRROR={'正面':('反面','背面'),'反面':('正面',),'背面':('正面',),'左边':('右边',),'右边':('左边',),
        '内侧':('外侧',),'外侧':('内侧',),'外面':('里面',),'里面':('外面',),'上面':('下面',),'下面':('上面',)}
RESET=r'(?P<cue>[，,。][嗯啊呃哦哎呀诶唔，,]{0,5}(?:不对|不是|不|说错了|我说错了)[，,。])'
GRADUAL=(
    (r'(?:窗户|窗子|窗帘|纱窗|帘子|大门|房门|门窗|门|百叶窗|阳台门|窗)',
     r'(?:关上|关好|关严|拉上|拉严|合上|打开|拉开|全部打开|关起来|全关上)',
     r'(?:留(?:上|着|出)?(?:一?条|一?道|一?点|个|一小条|一小道|一?个小|一点点|点)(?:小|细)?缝(?:隙)?|留一半|只开一半|开一半|开小点|开一点|留点空隙|拉一半)'),
    (r'(?:电视|电视机|音乐|音响|收音机|喇叭|音箱|广播|播放器|声音|音量)',
     r'(?:关上|关掉|关了|别放了|静音|调到最低|停掉|停了|暂停)',
     r'(?:调|开|放|弄)(?:得)?(?:小点|小声点|小声|低一点|小一点|小一些|小声一点|小一点儿|低点|轻点)'),
    (r'(?:电风扇|风扇|空调|灯|台灯|吊扇|落地扇|灯光|顶灯)',
     r'(?:关上|关掉|关了|熄掉|开到最大)',
     r'(?:调|开|换|留)(?:到)?(?:小点|小一点|弱风|最低档|低档|小风|小档|最小档|暗一点|暗点|弱一点|低点|低一点)'))
LEVEL=[re.compile(r'(?P<obj>(?:那个|这个|这台|那台|这扇|那扇|客厅的|房间的|卧室的|厨房的|阳台的|这边的|那边的)?'+o+r')'
                  r'(?P<first>'+a+r')'+RESET+r'(?P<last>'+b+r')(?P<tail>(?:就好|就行|吧|啊)?(?:[，,。！].*)?)')
       for o,a,b in GRADUAL]
HABIT=re.compile(
    r'(?P<obj>(?:这|那)(?:一)?(?:份|杯|瓶|壶|碗|道|盘|锅|条|款|身|套|件|双|个|张|段|首|支|回)[一-鿿]{1,6})'
    r'(?:跟|和|跟着)(?:昨天|上回|平时|平常|之前|上次|以前|往常|前天|中午|早上|往年)一样[，,]'
    r'(?P<first>[一-鿿]{2,5})'+RESET+
    r'(?P<when>今天|这次|这回|今晚|明天|这一次)(?P<act>想要|就要|要|来|换成|改成|改用|用|选)'
    r'(?P<last>[一-鿿]{2,6})(?P<tail>[，,。！].*)?')
GROUPS=(('清蒸','红烧','干烧','清炖','炖汤','干煎','油煎','糖醋','水煮','酱烧','烤的','香煎','炒的','蒸的','凉拌','干炒','干锅'),
        ('常温','冰的','热的','加冰','去冰','少冰','多冰','温的','凉的','微冰','正常冰','半冰'),
        ('全糖','少糖','半糖','正常糖','微糖','双倍糖','低糖','七分糖','三分糖','无糖','五分糖'),
        ('特辣','微辣','中辣','重辣','麻辣','少辣','清汤','清淡','原味','加辣'),
        ('黑色','红色','绿色','蓝色','灰色','粉色','紫色','黄色','白色','咖啡色','棕色','藏青色','米色'),
        ('大份','中份','小份'),('大杯','小杯','中杯','超大杯'),('大碗','小碗','中碗'),
        ('单面','双面'),('彩色','黑白'),('横向','纵向'),('横版','竖版'))
YEAR=re.compile(r'(?P<head>我记得|我印象里|印象中|我印象中|我记着)(?:是|应该是)?'
                r'(?P<guess>(?P<decade>(?:一九|二[零〇])?[一二三四五六七八九])几年)[，,](?P<first>(?P=decade)[一二三四五六七八九零〇]年)'
                r'(?P<cue>[。，,](?:等会儿?|等一下|哦不|不对|我想想|等下|等一等|等等)[，,])'
                r'(?P<hedge>应该是|大约是|大概是|好像是)(?P<last>(?P=decade)[一二三四五六七八九零〇]年)'
                r'(?P<tail>[，,。！].{0,28})?')

def value(s):
    """Read only canonical integers. Spoken abbreviated hundreds are ambiguous."""
    if s.isascii():return int(s) if s.isdigit() and s[:1]!='0' else None
    s=s.replace('两','二')
    m=re.fullmatch(r'(?:([一二三四五六七八九])百)?(零)?([一二三四五六七八九]?)十([一二三四五六七八九]?)',s)
    if m:
        if m[2] or (m[1] and not m[3]):return
        return 100*DIGITS.index(m[1]or'零')+10*DIGITS.index(m[3]or'一')+DIGITS.index(m[4]or'零')
    m=re.fullmatch(r'([一二三四五六七八九])百(?:零([一二三四五六七八九]))?',s)
    if m:return 100*DIGITS.index(m[1])+DIGITS.index(m[2]or'零')
    if len(s)==1 and s in DIGITS[1:]:return DIGITS.index(s)


def valid_size(m):
    if not m:return False
    x,y=value(m['x']),value(m['y'])
    if not x or not y:return False
    return x==10*y if m['change']=='多' else 10*x==y


def held(t):
    if not isinstance(t,str) or len(t)>280:return False
    if not SHIFT.search(t):return False
    # The magnitude relation must be checkable *before* any planner
    # discards an earlier value. The policy extends to malformed units.
    return not valid_size(SIZE.fullmatch(t))


def corroborated(plans,m,name,role,coverage=.70):
    return all(plan.tight(p,*m.span(name),role,coverage) for p in plans)


def constrained(t,m,plans,kind):
    tail=m['tail']or''
    if RESUME.search(tail) or len(tail)>35:return
    if kind=='side':
        # Restriction words are frequently tagged as part of the cue.
        # Preserve them literally and check the action and side separately.
        if not all(plan.tight(p,m.start('b')-len(m['action']),m.end('b'),plan.NEW,.96) for p in plans):return
    elif not corroborated(plans,m,'last',plan.NEW,.66):return
    if not corroborated(plans,m,'cue' if kind not in ('rate','scale')else'withdraw',plan.CUE,.65):return
    if not corroborated(plans,m,'first',plan.OUT,.5 if kind in ('scale','side')else .8):return
    if kind=='scale':
        if not valid_size(m) or re.search('左右|大概|约|[0-9一二三四五六七八九十百千万两零不没要能]|之前|实际|刚才|隔壁|另外',m['label']):return
        if m['detail'] and re.search('零|错|改|少|多|别|才|本来|[一二三四五六七八九十百千万0-9]|还是|没有|可能',m['detail']):return
        if tail and not re.fullmatch(r'(?:[，,。](?:其他|其它|长|宽|高|深|厚|高度|长度|宽度|厚度|深度|直径|周长|其余(?:部分)?)(?:都|就|也)?(?:不[用要必]?[动改变]|没变|照旧|保持不变))?[。！]?',tail):return
        return m['label']+m['last']+(m['detail']or'')+tail
    if kind=='rate':
        if m['a']==m['b']or re.search(r'不|暂|如果|可能|曾经|至少|希望|打算|上次|还没|[0-9]|最多|至少|每个|还是|一天和|每[天周月]',m['prefix']):return
        # Everything outside the two explicitly stated rates and withdrawal
        # is copied. Reject a competing second basis in the trailing phrase.
        if m['basis']in tail or (tail and re.search(r'仍然|一共|另外|刚才|这个|前面|上面|原来|之前',tail)):return
        if m['a'].isascii()!=m['b'].isascii():return
        return m['prefix']+t[m.start('last'):]
    if kind=='side':
        if m['b']not in MIRROR[m['a']] or re.search('别|不|没|只|如果|还是|应该|要是|[你他她]|说|听|好像|打算|跟|和|先|再|[零一二两三四五六七八九十百千]',m['subject']):return
        if not m['prohibit'].startswith(m['action']) and not (
            '水'in (m['what']or'') and m['prohibit'] in ('碰水','沾水','见水','进水','湿水')):return
        if '水' in (m['what']or'') and '水' not in m['prohibit']:return
        if m['what'] and m['what']not in ('水','点水','一点水','一下'):return
        if re.search('反面.{0,3}不|正面.{0,3}不|还是|但是|其实|别的|可以|改|另|再|只能',m['prohibit']):return
        return m['subject']+m['last']+tail
    if kind=='level':
        if not tail or len(tail.strip('，,。！？吧啊'))<3:return
        if re.search('现在不|留着|全关|全开|其实|要不然|当时|刚才|第一|第二|上次|也行|开会|等[他她你我]|暂时|都可以|后来|记住|你说|再想',tail):return
        return m['obj']+m['last']+tail
    if kind=='habit':
        if m['first']==m['last']or not any(m['first']in s and m['last']in s for s in GROUPS):return
        if re.search('没|倒是|应该|还是|跟|和|不|别|要|换|说|过敏|忌口|先|再',m['obj']):return
        if re.search('刚才|要不|上次|跟|换|两个|两种|或者|各|我说|别人的|昨天|那次|算上',tail):return
        return m['obj']+t[m.start('when'):]
    if kind=='year':
        if m['first']==m['last'] or not tail or re.search('年|月|[0-9]|另|可能|未必|应当|那件|那次|其实|当时说|还要|不记得|原本|想了想|还没|再说',tail):return
        if len(m['decade'])not in (1,3) or (len(m['decade'])==3 and not m['decade'].startswith(('一九','二〇','二零'))):return
        if not corroborated(plans,m,'guess',plan.OUT,.86):return
        return m['head']+t[m.start('hedge'):]


def consider(editor,t,initial,pending):
    if (not isinstance(t,str) or not 10<=len(t)<=94
            or not all(h in editor.heads.text for h in ('turn','dialog'))):return
    item=None
    for tag,expr in (('scale',SIZE),('rate',RATE),('side',FACES),('year',YEAR),
                     ('habit',HABIT),*(('level',x)for x in LEVEL)):
        if m:=expr.fullmatch(t):
            item=(tag,m)
            break
    if not item:return
    tag,m=item
    kept=(t,dict(revisionDeferred=1,keepQualification=1))
    inspected=t if tag!='year' else t[:m.start('hedge')]+t[m.end('hedge'):]
    if (any(z and 'fallback'in k.lower() for k,z in initial[1].items())
            or nounedge19.literal(t,'') or BLOCK.search(inspected) or pending.search(inspected)
            or plan.avoid(t,initial) or reported19.retain(t) or respect19.EXACT.search(t)):return kept
    pair=plan.predict(editor,t),dialogrule19.predict(editor,t)
    if not all(p.mode==plan.DIRECT and p.minimum>.43 for p in pair):return kept
    if min(p.score for p in pair)<.94 and not (
        tag=='year' and min(p.score for p in pair)>.54 and max(p.score for p in pair)>.995
        and min(p.minimum for p in pair)>.75):return kept
    out=constrained(t,m,pair,tag)
    if not out or not 5<=len(out)<len(t) or re.search('[，。！,]{2}|^[，。！,]|的的|是是',out):return kept
    return plan.result(out,min(pair,key=lambda p:p.score),tag,dualPlan=1,dialogPlan=1,checkedPhrase=1)

