"""Resolve explicit spoken corrections. Never infer an unspoken replacement.

Only the local argument of a compatible predicate or a matching typed value
can change. A chain of corrections is atomic. If any step is ambiguous the
entire original utterance survives, including all punctuation and spacing.
"""
import re


def alternatives(words):
    return '(?:' + '|'.join(sorted(map(re.escape, words.split()), key=len, reverse=True)) + ')'


SEP = r'[，,、 \t]'
WAIT = r'(?:等一等|等一下|等会儿?|稍等(?:一下)?|等等|等下|算了)'
SLIP = (r'(?:我?(?:刚才|刚刚|刚|前面)?又?(?:说|讲|念|报|读|看|记|听|数|写|算|打|弄|选)'
        r'(?:错|反|漏|颠倒)(?:了|啦)?|口误(?:了)?|(?:我)?(?:改主意|想错|搞错)了|'
        r'我收回(?:刚才|前面)?(?:这|那)?句话|我重新(?:看|数|算|核对)了(?:一下)?|'
        r'我(?:看|数|查|算|核对|确认)了一下)')
FIX = r'(?:我?再?更正(?:一下|为)?|纠正(?:一下)?|改口(?:说)?|我?改一下|我是说|我想说的是|准确地说|我的意思是)'
CHANGE = r'(?:(?:临时|最后|最终|还是|决定|重新|现在)(?=改(?:成|为|到|在|用|坐|选)|换成))'
INLINE = rf'(?:(?:啊|哦|噢|哎|呃|嗯)?(?:{SLIP}|{FIX}|不对(?:不对)?)|[啊哦噢哎]不)'
# A bare "不" needs a pause, unlike an explicit admission of a mistake.
CUE = re.compile(
    rf'(?P<lead>^|{SEP}{{1,5}}|(?<=[。！!])(?={SLIP}|{FIX}|[啊哦噢哎]不)|'
    rf'(?<=[一-鿿A-Za-z0-9%％])(?={INLINE}))'
    rf'(?:(?:哦|噢|哎|啊|呃|嗯|唉|欸|不好意思|抱歉|对不起|{WAIT}|不(?={SEP})){SEP}{{0,3}}){{0,3}}'
    rf'(?P<cue>{SLIP}|{FIX}|{CHANGE}|不对(?:不对)?|不不不?|不是(?={SEP})|不(?={SEP})|'
    rf'{WAIT}(?={SEP}|改成|换成)|[啊哦哎噢]{SEP}{{0,2}}应该(?=是|改|找|用|去|选)|'
    rf'[啊哦哎噢]不(?![对是过要能行如])|(?<=[啊哦哎噢])不(?![对是过要能行如]))')

# Explicit transcription, a different speaker, questions, conditional plans,
# and irreversible or sensitive values are out of scope for this mode.
BLOCK = re.compile(
    r'''[“”‘’「」《》『』"'？?\x60<>@\\]|https?://|'''
    r'原话|原句|原文|逐字|原封|一字不|照抄|照读|照着念|重复一遍|再说一遍|强调|'
    r'原样(?:记|写|录|转|抄|读|输|保留)|保留原|保留.{0,5}(?:改口|两种|说法)|不要改|'
    r'台词|台本|引号|引用|故意|举例|示例|反例|例句|例子|拼写|同音|写着|念的是|这个词|这句话不对|'
    r'(?:老师|师傅|同学|客户|经理|同事|主任|小[一-鿿])(?:刚才|刚)?说|不同意|不赞成|'
    r'(?:他|她|你|他们|她们|别人|对方|有人)(?:刚才|刚|也|曾经)?(?:说|讲|提议|认为)|'
    r'不是说|没(?:有)?说|刚才说的|原本说的|说的是不是|难道|究竟|是不是|到底|为何|为什么|怎么会|'
    r'凭什么|能不能|对不对|行不行|还要不要|可不可以|能否|是否|难不成|吗(?:[，,。！!\s]|$)|'
    r'如果|假如|假设|万一|要是|除非|否则|倘若|只要|即使|一旦|前提是|的情况下|'
    r'不然|或许|可能|或者|还是说|二选一|分别|两种|未定|待定|没决定|不一定|不确定|'
    r'都可以|都行|也行|均可|也要|也留|也保留|都记|都写|两边都|承诺|签字同意|'
    r'不应该|暂时|比较|不改|同时|都(?:留|对|得留|要保留)|改前|改后|修改原因|修改记录|'
    r'银行|银行卡|卡号|账号|帐号|户名|账户|转账|汇款|身份证|收款|金额|价格|报价|定金|'
    r'密码|口令|验证码|密钥|令牌|药|处方|剂量|毫克|微克|胰岛素|'
    r'人民币|美元|欧元|[￥¥$]|(?:\d|[零一二三四五六七八九十百千万亿两])(?:元|块钱)|'
    r'扣款|付款|支付|退款|收钱|借款|贷款|税率|利率|余额|预算|保密|隐私|'
    r'手机号|电话号码|证件号|订单号|门禁码|取件码|提货码|口令|护照|授权|权限|签署|签约|下单|'
    r'推送|发布|安装|执行|运行命令|提交|清空|注销|格式化|撤销|撤回|'
    r'停止服务|生产环境|数据库|(?:强制|彻底)删除')

BREAK = re.compile(r'[，,。！!；;、\r\n]')
LEAD = re.compile(r'^(?:我想说的是|我说的是|准确地说|其实是|应该(?:是|为)?|正确的是|'
                  r'最后|最终|还是|那就|就|改成|改为|换成|换为|调整到|调整为|换到|改回|'
                  r'改(?=去|坐|用|选|定|订|喝|买|吃|找|叫|搭|寄|发|交|住|穿|拿|看)|'
                  r'改到|改在|换|是|为){0,4}')
NEG = re.compile('不|没|未|无须|无权|无需|无效|非得|禁止|不能|别|取消|拒绝|'
                 '必须|不得|勿|莫|并非|否决|否认|同意|允许|批准|删掉|删除|销毁|转给|上传')
CONFLICT = re.compile(
    '以为|刚才|原来|本来|之前|先前|两个都|都要|还要|也要|又要|另外|同时|另一个|'
    '各自|改前|改后|第一组|第二组|分别|怎么|哪(?:里|个|种|边|天)|为何|'
    '原因|出错|有问题|错误|需要先|应该先|核实|好像|可能|到底|'
    '谁说|怀疑|觉得|认为|猜测|意思是|区别|是指|才对吗|说的是|不同意|这句话|'
    '要求|先后|也可以|再去|还得|以便|说法|多少钱|哪天|错在|那句|写在|'
    '要先|不太|还在|条件是|所以|后来|然后|改的话')
NEW_CLAUSE = re.compile('因为|所以|结果|后来|我还|也|另|否则|反而|而是|再|但是|但|不过|而且|'
                        '还要|然后|之后|接着|同时|并且|顺便|等到|现在|还有|只是|应该|最好|'
                        '请先别|帮忙确认|请问|可以|怎么办|知道|错误|都|两个|这里|那里')
PRONOUN = re.compile('咱们?|我们?|你们?|他(?:们)?|她们?|它们?|您')
POST = re.compile('(?:就可以了|就好了|就行了|就行|就好|即可|吧|好了|好|啦|了|谢谢|啊)?$')
NUM = r'(?:[零〇一二三四五六七八九十百千万亿两俩]+|\d+)'
DEC = rf'{NUM}(?:[.．点]{NUM})?'
NUMERIC = re.compile(r'[零〇一二三四五六七八九十百千万亿两俩\d%％]')
UNIT = alternatives('毫秒 分钟 小时 秒 天 星期 个月 年 月 日 号 晚 周 次 分 米 公分 厘米 毫米 公里 '
                    '平方米 平米 千米 公斤 千克 克 斤 毫升 升 度 张 杯 份 把 个 瓶 间 页 本 支 条 '
                    '件 趟 辆 套 台 箱 包 盏 组 楼 幕 排 节 班 名 人 座 层 场 期 行 列 位 只 块 '
                    '袋 片 盘 盒 版 遍 轮 章 站 床 边 级 盆 对 束 枚')
DAY = r'(?:(?:这|本|下下|下|上)?(?:周|星期|礼拜)[一二三四五六日天1-7]|大后天|[今明后昨]天)'
PERIOD = r'(?:清晨|早上|早晨|上午|中午|下午|傍晚|晚上|夜里|凌晨|今晚|今早|明早|明晚)'
CLOCK = rf'(?:{PERIOD})?{NUM}(?:点(?:半|整|[一三13]刻|{NUM}分?)?|[:：]\d{{2}})'
SHAPES = [(kind,re.compile(pattern,re.I)) for kind,pattern in (
    ('date',rf'{NUM}月{NUM}[日号]'), ('day',DAY), ('clock',CLOCK), ('period',PERIOD),
    ('color',r'[深浅淡纯亮暗天水粉橘玫藏酒草墨米银]?[红黄蓝白绿灰黑金紫橙青棕褐银粉咖]色'),
    ('percent',rf'(?:百分之{DEC}|{DEC}[%％])'),
    ('quantity',rf'{DEC}[ \t]*(?P<unit>{UNIT})'),
    ('format',r'PDF|Word|Excel|PPTX?|CSV|JSON|PNG|JPE?G|Markdown|TXT|横版|竖版|横向|纵向'),
    ('paper',r'(?<![A-Za-z\d])[AB][0-6](?![A-Za-z\d])'),
    ('transport',r'公交车?|地铁|高铁|火车|出租车|动车|大巴|飞机|汽车|轮船|自行车|步行|打车|骑车|开车|空运|海运|陆运')
)]
DELIVERY = alternatives('发给 发到 寄给 寄到 送到 送给 交给 交到 递给 递到 抄送给')
ACTION = re.compile(DELIVERY + '|' + alternatives(
    '选用 选择 放在 放到 设为 定为 定在 订在 约在 约到 叫做 改成 改为 换成 另存为 保存为 写成 安排在 '
    '安排到 容量为 联系 前往 预留 预订 预定 打印 准备 补充 领取 购买 检查 核对 预约 确定 '
    '播放 排练 采购 确认 使用 拍摄 留下 打包 采用 命名为 导出为 需要 订购 请 让 由 给 '
    '买 点 吃 喝 选 用 要 叫 去 找 写 订 到 为 是 坐 在 看 拿 带 发 补 搭 穿 住 做 听 送 寄 放 见'))
ROLE = re.compile('负责|代领|领取|代收|接待|主持|代办|代替|整理|核对|汇报|统计|签收|转交|参加|来拿')
GIVING = re.compile(DELIVERY)
VALUE = re.compile(r'[一-鿿A-Za-z]{1,15}')
QTY = re.compile(rf'{DEC}[ \t]*{UNIT}')
FILLER = re.compile('(?:呃|嗯|那个|哦|啊|就是|哎)+')
OMISSION = re.compile('(?:检查|核对|发送|交给|负责|出发|集合|见面|到达|结束|开会|寄出|回来|'
                      '开始|送到|联系|前往|出门|提醒|出差|排练|播放|出席|打印|开|见|到|去|吃|喝|买|看|订|坐)')


def suffix(tail, rest):
    """Retain the complement omitted by the second mention of an argument."""
    if tail == rest:
        return rest
    if not tail:
        if POST.fullmatch(rest) or re.match(rf'{PERIOD}|{CLOCK}|见|开|到|出发|碰|开始|结束|举行|集合|聚餐|的|左右|准时|寄出',rest):
            return rest
        return
    if len(tail)>18 or tail.endswith(('在','和','给','去','到','对','从','与','或者','还是')):
        return
    if POST.fullmatch(rest):
        if not POST.fullmatch(tail):
            return tail+rest
        return rest
    short = tail.removeprefix('就')
    if short.startswith(rest) and OMISSION.match(rest):
        return short
    if rest.startswith(tail) and POST.fullmatch(rest[len(tail):]):
        return rest


def typed(before, after, depth=0):
    """Replace one value of the same kind, retaining units and time scope."""
    for kind, rx in SHAPES:
        right = rx.search(after)
        if not right:
            continue
        lead = after[:right.start()].strip()
        if len(lead)>16 or lead.endswith(('.', '．', '负', '-', '+')):
            continue
        hits = [m for m in rx.finditer(before) if before[:m.start()].rstrip().endswith(lead)]
        if kind=='day' and len(hits)>1:
            hits = [m for m in hits if m[0].endswith('天')==right[0].endswith('天')]
        if len(hits)!=1:
            continue
        old = hits[0]
        prefix = before[:old.start()]
        if prefix.endswith(('.', '．', '负', '-', '+')):
            continue
        if kind=='quantity' and old['unit']!=right['unit']:
            continue
        part = right[0]
        if kind=='clock':
            period = re.match(PERIOD,old[0])
            time = re.search(r'(\d+)[:：](\d+)',part)
            if time and (int(time[1])>23 or int(time[2])>59):
                continue
            if period and not re.match(PERIOD,part) and not (time and int(time[1])>12):
                part = period[0]+part
        if kind=='day':
            week = re.match('(?:下下|下|上|这|本)(?=周|星期|礼拜)',old[0])
            if week and re.match('周|星期|礼拜',part):
                part = week[0]+part
        tail, rest = before[old.end():], after[right.end():]
        if kind=='clock' and any(re.match('刻|半|整|分|秒|[.．:]|度|公斤',s) for s in (tail,rest)):
            continue
        if kind=='quantity' and any(re.match('钟|秒|刻|半|整|[.．:]',s) for s in (tail,rest)):
            continue
        end = suffix(tail,rest)
        if (kind=='quantity' and re.fullmatch('[一-鿿]{0,6}',tail) and re.fullmatch('[一-鿿]{1,6}',rest)
                and not ACTION.search(tail+rest) and not NUMERIC.search(tail+rest)
                and not NEW_CLAUSE.match(rest) and not POST.fullmatch(rest)
                and not re.search('继续|留下|还要|全部|总共|已经|之前|以后|才|仍然|才行',tail+rest)):
            end = rest
        if end is None and depth<2 and kind in ('date','day','period') and tail and rest:
            end = typed(tail,rest,depth+1)
        if end is not None and (old[0]!=part or tail!=end):
            return prefix+part+end


def roles(old,new):
    """Retain a duty after a second, abbreviated mention of the assignee."""
    a,b = ROLE.search(old),ROLE.search(new)
    if not a or not b or a[0]!=b[0] or not min(a.start(),b.start()):
        return
    if len(old[a.end():]) and not new[b.end():]:
        return new+old[a.end():]
    if old[a.end():]==new[b.end():]:
        return new


def objects(before,after,weak):
    """Require a predicate repeated in the correction, or a short noun slot."""
    frames = list(ACTION.finditer(before))
    for act in reversed(frames):
        old = before[act.end():].strip()
        if not old or len(old)>15:
            continue
        offered = GIVING if GIVING.fullmatch(act[0]) else re.compile(re.escape(act[0]))
        for right in offered.finditer(after):
            offset = act.start()-right.start()
            if offset<0 or before[offset:act.start()]!=after[:right.start()]:
                continue
            new = after[right.end():].strip()
            if not VALUE.fullmatch(old) or not VALUE.fullmatch(new) or NUMERIC.search(old+new):
                continue
            if len(old)>len(new)+6 or old==new:
                continue
            if act[0] in ('请','让','由','给') and (ROLE.search(old) or ROLE.search(new)):
                new = roles(old,new)
                if not new:
                    continue
            prefix = before[:offset]
            if prefix.endswith('就') and not after.startswith('就'):
                prefix = prefix[:-1]
            return prefix+after[:right.end()]+new
    if weak or not frames or not VALUE.fullmatch(after) or len(after)>10:
        return
    # A classifier can precede a noun whose first character is itself a
    # possible verb. Treat the whole noun as the argument after the measure.
    act = next((a for a in reversed(frames) if QTY.match(before,a.end())),frames[-1])
    if act[0] in ('请','让','由','给') or ACTION.match(after) or re.search('要求|让我|让人|让送|找人',after):
        return
    start = act.end()
    quantity = QTY.match(before,start)
    if quantity:
        start = quantity.end()
    old = before[start:]
    if not VALUE.fullmatch(old) or NUMERIC.search(old+after) or len(old)>len(after)+4:
        return
    if any(bool(rx.fullmatch(old))!=bool(rx.fullmatch(after)) for _,rx in SHAPES):
        return
    if ROLE.search(old+after):
        return
    return before[:start]+after


def change(before, spoken, cue):
    if not before or not spoken or len(before)>64 or len(spoken)>45:
        return
    if CONFLICT.search(before+spoken):
        return
    intro = LEAD.match(spoken)[0]
    after = spoken[len(intro):].strip()
    if not after or NEW_CLAUSE.match(after) or FILLER.fullmatch(after):
        return
    if '收回' in cue:
        # An explicit withdrawal may keep a previously threatened object.
        old = re.fullmatch(r'(?:把|将)(.{1,10}?)(?:永久|直接)?(?:删除|删掉|销毁)',before)
        if old and re.fullmatch(r'(?:先|暂时)?(?:保留|保存|留着)'+re.escape(old[1]),after):
            return after
        return
    if NEG.search(before+after):
        return
    if '反' in cue:
        for a,b in (('关闭','开启'),('打开','关闭'),('关闭','打开'),('开启','关闭')):
            if before.startswith(a) and after.startswith(b) and before[len(a):]==after[len(b):] and len(after)>len(b):
                return after
    weak = bool(re.fullmatch(WAIT,cue)) and not intro
    if weak and not GIVING.match(after):
        return
    candidate = (None if weak else typed(before,after)) or objects(before,after,weak)
    if candidate and PRONOUN.findall(candidate)==PRONOUN.findall(before):
        return candidate


def resolve(text):
    if not 5<=len(text)<=256 or BLOCK.search(text):
        return text
    original = text
    for _ in range(4):
        marker = CUE.search(text)
        if not marker:
            return text
        left = text[:marker.start()].rstrip('，,、 \t。！!')
        right = text[marker.end():].lstrip('，,、 \t')
        before = BREAK.split(left)[-1].strip()
        spoken = BREAK.split(right,1)[0].strip()
        if not before or not spoken:
            return original
        if (not marker['lead'] and marker['cue'].startswith('不对')
                and before.endswith(('时间','颜色','号码','说法','方案','数据','位置','方向','名称',
                                     '名字','答案','数量','内容','版本','顺序','尺寸','要求','建议'))):
            return original
        value = change(before,spoken,marker['cue'])
        if not value or value==before:
            return original
        text = left[:left.rfind(before)]+value+right[len(spoken):]
    return original if CUE.search(text) else text


def revise(editor,text):
    result = resolve(text)
    if result!=text:
        return result,dict(explicitRevision=1)
    if CUE.search(text) or BLOCK.search(text):
        return text,dict(revisionDeferred=1)
    return editor.analyze(text,faithful=True)
