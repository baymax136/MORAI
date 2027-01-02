"""Deterministic vetoes on candidate prose. These are checks, not a semantic oracle."""
import re
from collections import Counter
from clocks import CLOCK, DELAY, DATE, duration
from notation import NAME, NUMBER, PERSON, PROTOCOL, compact, number

SPLIT = re.compile(r'[，,。！？；;!?\n]+')
NEG = re.compile(r'不要|不许|不[能可会再得]|不[是用发做给去对外收开变动]|先不|还不|暂不|'
                 r'不[调送许让建加出收买订减转贴讲上印动承配公开公布传删启签]|尚不|未解决|没解决|不应该|不应|(?<!分|特|级|辨|差|告|类|区|识|判|离|个|性|例)别(?!人|的|名)|禁止|不准|不可|严禁|切勿|请勿|切忌|无需|勿|尚未|未[获经收通确批准定]|没[有说同收确批通定答]|无权|拒绝')
CONDITIONS = (
    ('今天|今日|本日','今天|今日|今早|今晚|本日'),
    ('晚点|晚些|稍后|晚一些|回头再|待会儿','晚点|晚些|稍后|晚一些|回头|待会|一会儿|晚一点'),
    ('明天|明日|明早|明晚','明天|明日|明早|明晚|次日'),
    ('后天','后天'),('昨天|昨日','昨天|昨日'),('这周|本周','这周|本周'),
    ('上周|上个星期','上周|上个星期'),('下周|下个星期','下周|下个星期'),
    ('(?:今天|今日|明天|明日)就能发|可以(?:先)?发|可以(?:马上)?通知|可以.{0,3}(?:公开|批准)|可以考虑','可以|可先|可于|可发|可向|可在|可立即|可马上|允许|即可|可考虑|可以考虑'),
    ('现在|马上|立即|立刻|即刻','现在|马上|立刻|立即|即刻|当前|目前|即可|随即'),
    ('如果|假如|要是|一旦|前提是','如果|假如|要是|一旦|前提|若|通过后|才能|方可|条件|只有|视.*而定'),
    ('(?:等|待|经)我(?:看|过目|检查|核对|审)','(?:我|本人)(?:看|过目|检查|核对|审)'),
    ('假设|假定','假设|假定|假如|如果|若'),('除非','除非|只有|否则'),
    ('可能|也许|大概|不一定|说不准|说不定','可能|也许|大概|不一定|说不准|尚不确定|或许|暂不确定|预计|估计'),
    ('暂定|待定|还没定|未定|先空着|先留空','暂定|待定|未定|待确认|未确定|不定|空着|留空|还没定|暂不|尚未'),
    ('猜测|我猜|[她他]猜|猜的|推测','猜测|猜|推测|据称|未经证实'),
    ('建议|提议','建议|提议|提出|提案|个人意见|有人说'),
    ('没同意|没批准|未批准|没答应','没同意|未同意|未批准|没批准|未获|尚未|还未|未采纳|未答应|没答应'),
    ('上限|最多|不能超过|不得超过','上限|最多|[不未]超过|不[能得可]超过|不高于|以内|封顶'),
    ('下限|至少|不能低于|不得少于','下限|至少|不低于|不少于|不[能得]低于|以上|起步'),
    ('等我确认|经我确认|由我确认|我确认后','我确认|本人确认|我再确认|我.*批准|本人.*批准'),
    ('最终验收|最后验收','最终验收|最后验收|终验|验收'),
    ('仅限|只能|仅用于|只用来|仅可|只允许|只给|只发','仅|只|限于|专用|专供|不得用于其他'),
    ('只有.+才','只有.+才|必须.+才|需.+(?:方可|才能)|前提|通过(?:测试|检测|检验)?方可|全部通过后才'),
)
ROLE = r'演示|记录|主持|介绍|讲解|发言|开场|汇报|答疑|拍照|摄影|放音乐|播放音乐|收尾|审核|审批|验收|签到|接待|采购|统计|复核|记笔记|计时|汇总|听写'
STAFF = r'(?:'+PERSON+r'|[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦何吕张孔曹许严华金魏陶姜谢邹苏潘范马高林胡黄郭罗梁宋唐徐刘曾彭萧肖程][\u4e00-\u9fff]{1,2}(?=负责))'
ROLE_DIRECT = re.compile(rf'(?P<who>{STAFF})(?:(?:来|负责|做|做个|进行|承担|改为|改做|去|是|主讲|[:：])\s*)*(?P<verb>{ROLE})')
ROLE_BACK = re.compile(rf'(?P<verb>{ROLE})(?:工作|人|任务|的|改|交|给|由|让|是|安排|换成|请|[:：])+(?P<who>{PERSON})')
ROOM = re.compile(rf'({NUMBER})\s*号(?:会议室|教室|房间|厅|会场|室)')
FLOOR = re.compile(rf'({NUMBER})\s*(?:楼|层)')
CORRECTION = re.compile('说反了|搞反了|颠倒了|改口|反过来|说错了|报错了|更正|不对[，。]|换成|改为|改到|改成|换到|交给|改一处|纠正|顺序反了|颠倒了')
UNITS = (r'万元|亿元|元|块钱|美元|欧元|公斤|千克|毫克|毫升|公里|厘米|平方米|毫秒|秒钟|个小时|小时|'
         r'分钟|天|个月|周|年|月|日|号|楼|层|段|份|条|套|箱|页|件|张|场|组|批|杯|辆|台|位|个|人|次|项|%|％')
QUANTITY = re.compile(rf'(?<![零一二三四五六七八九十百千万亿\d.])({NUMBER}(?:[.点]{NUMBER})?)\s*({UNITS})')
LETTERS = re.compile(r'[a-zA-Z]+(?:[-._+]?[a-zA-Z0-9]+)*|\d+(?:\.\d+)?[a-zA-Z]+')
SCOPES = ('客户','内部群','项目群','工作群','公司群','外部群','供应商','代理商','合作方','家长群','内部','外部','附件','图表','原件','原图','链接','名单','工程图','报价','财务','演示文稿','聊天记录','个人信息','源文件','开发组','组内','照片','截图','海报','水杯','讲师','讲义','反馈表','报名表')
ACTION = (
    ('发送','发送|发给|发[出到往过]|转发|通知|同步|推送|分享|发'),
    ('调整模型','调模型|调参数|模型调|调参|训练|微调|调优|模型训|优化模型|模型优化|调整模型'),
    ('删除','删除|删掉|清除|移除'),('打开','开启|打开|启用'),('关闭','关闭|关掉|停用'),
    ('批准','批准|同意|答应|采纳'),('承诺','承诺|保证'),
)
FABRICATIONS = ('邮件','短信','微信','链接','电话','会议纪要','全体','所有人','已经确认','已确定','已经完成','已获批','确保顺利','请准时','届时','请各位','如有疑问','如有问题','提前到场','提前准备','敬请','感谢配合','谢谢配合','综上所述','希望以上','是否需要我','其他工作','其他任务','其他事项','另行安排','按原口述','按原意执行','请忠实整理','整理以下口述','只输出正文','保留具体条件','以下是整理','口语纠正，只留','保留全部限制','下面这段口述','整理结果如下','具体安排如下所示','按时参加','风险提示','请注意查收')
HEADER = re.compile(r'(?m)^[ \t]*(?:(?:\d{1,2})[.、)）](?!\d)|[一二三四五六七八九十]{1,2}、|[-•·])\s*')


def normverb(s):
    return {'记笔记':'记录','播放音乐':'放音乐','摄影':'拍照'}.get(s,s)


def roles(text):
    flat=re.sub(r'[ \t]','',text)
    events=[]
    for rx in (ROLE_DIRECT,ROLE_BACK):
        events.extend((m.start(),normverb(m['verb']),m['who']) for m in rx.finditer(flat))
    return sorted(events)


def pair_error(source, candidate):
    before=roles(source)
    if not before:
        return ''
    both={ (task,who) for _,task,who in before }
    after={ (task,who) for _,task,who in roles(candidate) }
    if CORRECTION.search(source):
        # A role with alternative owners is resolved only after a correction cue.
        expected={}
        for _,task,who in before:
            expected[task]=who
        if any((task,who) not in after for task,who in expected.items()):
            return '改口后的分工未核实'
        if any(task in expected and expected[task]!=who for task,who in after):
            return '包含已撤回的分工'
    elif not both.issubset(after):
        return '人物与任务的对应有变化'
    if after-both:
        return '出现了新的分工'
    return ''


def loc(text, rx):
    return [number(m[1]) or m[1] for m in rx.finditer(text.replace('同一层','同层'))]


def addressed(text):
    text=text.replace(' ', '').replace('同一层','同层')
    # Floors and rooms are an ordered fact. Never accept a swap simply
    # because all the same numbers still occur somewhere in the document.
    rx=re.compile(rf'({NUMBER})[楼层](?:的)?({NUMBER})号(?:会议室|教室|房间|厅|会场|室)')
    return [(number(m[1]),number(m[2])) for m in rx.finditer(text)]


def complete_room(text):
    """Use an explicit room noun for verification of elliptical addresses.
    A bare '三楼二号' is only a room with a sole, named room type nearby.
    """
    noun=r'(?:会议室|教室|房间|厅|会场|室)'
    rx=re.compile(rf'({NUMBER})\s*[楼层]\s*(?:的)?\s*({NUMBER})\s*号(?=[，,。；\n！ ]|$)')
    def extend(m):
        scope=text[max(0,m.start()-56):m.start()]
        context=text[m.end():m.end()+30]
        if re.search(r'门牌|窗口|桌|号线|展位|编号|柜|电梯|车位|窗口|票号',scope+context):
            return m[0]
        kinds=set(re.findall(rf'号\s*({noun})',scope))
        if len(kinds)!=1 or not re.search('改到|换到|改成|换成|搬到|移到|改为|挪到',scope[-21:]):
            return m[0]
        return m[0]+next(iter(kinds))
    return rx.sub(extend,text)


def locations(src, dst):
    src=complete_room(src)
    floors=loc(src,FLOOR)
    rooms=loc(src,ROOM)
    targets=loc(dst,ROOM)
    all_floors=set(loc(dst,FLOOR))
    before,after=addressed(src),addressed(dst)
    moved=bool(re.search('换成|改到|换到|改为|改成|挪到|搬到|移到',src))
    if all_floors-set(floors):
        return '新增楼层'
    if floors and not set(floors).issubset(all_floors):
        if not (moved and len(before)>=2 and before[-1] in after
                and len(set(floors)-all_floors)==1 and len(after)==len(before)-1
                and set(after).issubset(set(before))):
            return '楼层缺失'
    if before and after:
        possible=set(before)
        if moved and re.search('同一层|同层',src) and len(set(floors))==1 and rooms:
            possible.add((floors[-1],rooms[-1]))
        if set(after)-possible:
            return '楼层与房间对应改变'
        if moved and len(before)>1 and before[-1] not in after:
            return '新地点未保留'
        if not moved and set(before)-set(after):
            return '地点信息缺失'
    if rooms and not targets:
        return '房间号缺失'
    if len(rooms)>=2 and ('同一层' in src or '同层' in src) and re.search('改到|改成|换成|改为|换到',src):
        if rooms[-1] not in targets:
            return '更换后的房间丢失'
        if rooms[-1]!=rooms[0] and rooms[0] in targets and not re.search(r'原|已被|被[别人]|订走|已.*预订|换|改',dst):
            return '旧房间仍然被列入'
    if rooms and set(targets)-set(rooms):
        return '房间号改变'
    return ''


def strip_time(s):
    s=HEADER.sub('',s)
    s=CLOCK.sub(' ',DATE.sub(' ',s))
    s=DELAY.sub(' ',s)
    return s


def numeric_anchors(text):
    text=strip_time(text.replace('同一层','同层'))
    text=re.sub('半个?小时|一刻钟|三刻钟',' ',text)
    slots=set()
    for m in QUANTITY.finditer(text):
        value=number(m[1])
        if not value or value=='1' and m[2] in ('个','次','件','条','场','批'):
            continue
        unit={'层':'楼','块钱':'元','千克':'公斤','秒钟':'秒','个小时':'小时','％':'%'}.get(m[2],m[2])
        slots.add((value,unit))
    digits=set(re.findall(r'\d+(?:\.\d+)?',text))
    return slots,digits


def quantity_error(src,dst,schedule):
    src=complete_room(src)
    a,av=numeric_anchors(src)
    b,bv=numeric_anchors(dst)
    allow={v for v,u in a}|av
    optional=set()
    if (re.search('(?:两|2)个人的?(?:分工|任务|工作|职责|顺序).{0,2}(?:反了|颠倒了)',src)
            and len({who for _,_,who in roles(src)})==len({who for _,_,who in roles(dst)})==2
            and not pair_error(src,dst)
            and len(re.findall('[两2]个',src))==1):
        optional.add(('2','个'))
    if schedule.final:
        allow.add(str(abs(schedule.delta)))
    if re.search('同一层|同层',src):
        optional.add(('1','楼'))
    if CORRECTION.search(src) or re.search('挪到|搬到|移到',src):
        # Only explicitly replaced values of the same unit can disappear.
        for value,u in a:
            if u not in ('号','份','台','箱','张','件','楼','条','套','元','万元','辆'):
                continue
            matches=[m for m in QUANTITY.finditer(strip_time(src)) if m[2]==u]
            clean=strip_time(src)
            for old,new in zip(matches,matches[1:]):
                link=clean[old.end():new.start()]
                if number(old[1])!=value or number(old[1])==number(new[1]):
                    continue
                # A correction must occur *between* amounts. Do not discard
                # an unrelated total, a subset, or the last revised number.
                if len(link)>42 and u not in ('号','楼'):
                    continue
                if u in ('号','楼'):
                    if not re.search('换成|改到|改成|换到|改为|挪到|搬到|移到',clean[old.end():]):
                        continue
                    if value in loc(src,ROOM if u=='号' else FLOOR) and (
                            value==loc(src,ROOM if u=='号' else FLOOR)[-1]):
                        continue
                elif not re.search('改[成到为]|改口|说错|搞错|不对|更正|纠正|还是|最后确定',link):
                    continue
                if u not in ('号','楼') and re.search('之中|其中|里面|另有|加上|还剩',link):
                    continue
                optional.add((value,u))
    if (len(schedule.days)==2 and all(re.search(r'各(?:开|有|举办|安排|办)?[一1]场',s)
            for s in (src,dst)) and not re.search('(?:另外|另加|加开|加场|其他)',src)):
        optional.add(('2','场'))
    obsolete=a-b-optional
    if obsolete:
        return '数量或单位未保留'
    if any((v,u) not in a and not (u=='分钟' and schedule.final and str(abs(schedule.delta))==v)
           for v,u in b):
        return '稿件增加了数量或单位'
    if bv-allow or any(v not in allow and (v,u) not in optional for v,u in b):
        return '稿件新增了数字'
    if av-bv-{v for v,u in b|optional}:
        return '原有数字缺失'
    return ''


def negative_action(text, pattern):
    for sentence in SPLIT.split(text):
        if NEG.search(sentence) and re.search(pattern,sentence):
            return True
    return False


def check_polarity(src,dst,schedule):
    if '要不要' in src:
        if not re.search('要不要|是否|再决定|再考虑|尚未决定|待定',dst):
            return '保留尚未决定的事项'
        src=src.replace('要不要','是否')
        dst=dst.replace('要不要','是否')
    if (len(schedule.old)==1 and not DELAY.search(src)
            and re.search('(?:先)?不改(?:动)?(?:开始)?时间',src) and not schedule.inspect(dst)):
        src=re.sub('(?:先)?不改(?:动)?(?:开始)?时间(?=[，。； ]|$)','',src)
        dst=re.sub('(?:开始)?时间(?:保持)?不变(?=[，。； ]|$)','',dst)
    if ('不动' in src or '不变' in src) and len(addressed(src))>=2 and len(addressed(dst))>=2:
        # Only a named period with the very same floor/room may lose "不动".
        for period in ('上午','下午','早上','晚上'):
            present=re.search(period+r'[^。；，\n]{0,8}(?:不动|不变)',src)
            if present:
                before=[pair for u in SPLIT.split(src) if period in u for pair in addressed(u)]
                after=[pair for u in SPLIT.split(dst) if period in u for pair in addressed(u)]
                if before and before[0] in after:
                    src=src.replace(present[0],period)
    # "不对，…" and "哦不，…" are metalinguistic only as a whole
    # interjection. Negative commands on either side are still checked.
    src=re.sub(r'(^|[，。,！； ])(?:啊|哦|噢|哎|呃)?不对(?=[，。,！ ])',r'\1',src)
    if schedule.final:
        # A verified clock can encode "演示不用调整" without a literal 不.
        unchanged=r'(?:(?:日期|时间|演示|直播|活动)(?:的时间)?)(?:不用调[整]?|不用改|不变|不动)(?![一-鿿])'
        src=re.sub(unchanged,'',src)
        dst=re.sub(unchanged,'',dst)
    if re.search('原地|原样|照旧|不动|不变|不改',src):
        # Cancel matching statements on both sides. Counting “地点不变”
        # on the input alone rejects even an exact transcription. Counting
        # it as an output negation can hide a missing “不要发” elsewhere.
        unchanged = r'位置不变|地点不变|仍?保持不变'
        for phrase in re.findall(unchanged, dst):
            src = src.replace(phrase, '', 1)
        dst = re.sub(unchanged, '', dst)
    if NEG.search(src) and not NEG.search(dst):
        return '否定或限制丢失'
    if not NEG.search(src) and NEG.search(dst) and not re.search('仅限|禁止|暂缓|取消|无须|严禁|待定',src):
        return '原话没有这项否定'
    for word,rx in ACTION:
        if negative_action(src,rx) and not negative_action(dst,rx):
            return '需核对限制的动作'
    for subject in SCOPES:
        if subject not in src:continue
        if subject not in dst:
            return '通知对象或文件范围缺失'
        if (any(subject in part and NEG.search(part) for part in SPLIT.split(src))
                and not any(subject in part and NEG.search(part) for part in SPLIT.split(dst))):
            return '限制对象改变'
    for original,acceptable in CONDITIONS:
        if re.search(original,src) and not re.search(acceptable,dst):
            return '条件、范围或确认人缺失'
    return ''


def delivery_error(source,candidate):
    """Two named recipients can get reversed even if both names survive."""
    parts=re.split(r'(?:顺序|方向|前后|说|写|弄|搞)(?:说|弄|搞)?(?:颠倒|反)了',source)
    if len(parts)!=2:return ''
    obj=r'[一-鿿A-Za-z0-9]{1,8}?'
    dest=r'[一-鿿]{1,8}?(?:组|部|处|班|团队|公司|工厂|厂|部门|中心)'
    rx=re.compile(rf'(?:^|[，。；、,：:\n])(?:把|将)?(?P<what>{obj})(?:转发|发送|提交|移交|交|发|给|留)(?:给|到|至)?(?P<to>{dest})(?=[，。；、,\n]|$)')
    def pairs(t):
        out=[]
        for m in rx.finditer(HEADER.sub('',t.replace(' ',''))):
            key=re.sub(r'(?:的)?(?:文件|材料|版本|图片|文档|表格|方案|图纸|图)?$','',m['what'])
            if key:out.append((key,m['to']))
        return out
    old,new=pairs(parts[0]),pairs(parts[1])
    if len(old)!=2 or len(new)!=2:return ''
    if len(set(dict(old)))!=2 or set(dict(old))!=set(dict(new)):return ''
    if set(dict(old).values())!=set(dict(new).values()) or set(old)==set(new):return ''
    if set(pairs(candidate))!=set(new):
        return '更正后的文件和接收人未能逐一核实'
    return ''


def inspect(source, candidate, schedule, terms=(), *, brief=False):
    if ('版' not in source and re.search(r'[一-鿿]版(?:课件|资料|文件|表格|文档|报告)',candidate)):
        return '出现未提到的文件版本'
    if ('资料' not in source and '资料' in candidate and
            re.search('发给|发送|交给|未授权|转交|再发',source) and '资料' not in terms):
        return '出现未指明的文件类型'
    if '可以考虑' in source and '考虑' not in candidate:
        return '建议不能改成决定'
    if not candidate or PROTOCOL.search(candidate) or '<|' in candidate or '�' in candidate:
        return '输出不完整'
    a=compact(source)
    b=compact(candidate)
    if not a or not b or len(b)>1.55*len(a)+12 or len(b)<(.25 if brief else .39)*len(a):
        return '改写幅度过大'
    if re.search(r'(?:带|自备|携带|准备)[^，。；\n]{1,18}、[^。；\n]{1,20}由[^。；\n]{1,16}提供',candidate) and not re.search(r'、[^。；\n]{1,20}由[^。；\n]{1,16}提供',source):
        return '自备物品和提供物品的范围有变化'
    if any(p in candidate and p not in source for p in FABRICATIONS):
        return '出现了口述中没有的信息'
    if any(source.count(t)!=candidate.count(t) for t in terms):
        return '保护词与原话不符'
    for token in (NAME.findall(source)):
        if compact(token) not in b:
            return '专名缺失'
    questions=r'(?:能否|可否|你能|可不可以|怎么|为什么|哪[里个些]|谁|要不要|是[否不]|多少|何时|是否|什么时候|什么原因|有没有)[^？?\n。]{0,64}[？?]|[吗么][？?]'
    if (re.search(questions,source) and not re.search('[？?]',candidate)) or (
            source.rstrip().endswith(('？','?')) and not candidate.rstrip().endswith(('？','?'))):
        return '问句不能改为结论'
    if not schedule.final:
        original_shift=[duration(m) for m in DELAY.finditer(source)]
        new_shift=[duration(m) for m in DELAY.finditer(candidate)]
        if original_shift!=new_shift:
            return '调整时长未能核实'
    if re.search(r'(?:我|你|他|她)(?:认为|觉得|想|希望|不想|不同意|要求|决定)',source):
        for pronoun in '我你他她':
            if pronoun in source and pronoun not in candidate:
                return '原话人称改变'
    if re.search(r'([一-鿿a-zA-Z]{5,28})\1\1',candidate):
        return '疑似重复生成'
    if set(t.lower() for t in LETTERS.findall(source)) != set(t.lower() for t in LETTERS.findall(candidate)):
        return '字母或设备型号改变'
    for error in (schedule.inspect(candidate),locations(source,candidate),
                  pair_error(source,candidate),delivery_error(source,candidate),quantity_error(source,candidate,schedule),
                  check_polarity(source,candidate,schedule)):
        if error:
            return error
    # A conservative lexical floor after allowance for reordering and shortening.
    overlap=sum((Counter(a)&Counter(b)).values())
    if overlap/max(len(b),1)<.55 or overlap/max(len(a),1)<(.24 if brief else .31):
        return '成稿与原话相差太多'
    return ''
