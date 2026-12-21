"""Verify edits with the original surface form and a donor-free mask.

A well formed shorter name or a different person must survive even a
near-unanimous vote to repeat the previous sentence. No previous request
is stored. All scores are computed by the installed 1.9 encoder.
"""
import re

import numpy as np

import fracture19
import guardrail19 as guard
import lexical19
import literalspan19
import refer19
import relations19
import respect19
from phonetic13 import clean
from recovery17 import changed_region


NICK = re.compile(r'[小老阿][一-鿿]{1,2}(?=说|让|去|想|要|刚|还|也|叫|做|来|能|是|回|跟|的|在|和|有|没|把|正|会|负责|参加|今天|明天|老师|同学|[，。？；,;!?、]|$)')
PERSON = re.compile(r'(?:^|[，。；！？、,;!?\s]|通知|告诉|找|请|问|给|等|和|跟|换成|听|由|要|见到|叫|到|让|与|是|接|说|让给|介绍)'
                    r'(' + literalspan19.NAME + r')(?=(?:也|又|刚刚?|只|已经|都|才|想|有|明天|今天|先|再|还)?(?:说|去|来|负责|作|把|是|请|在|找|没|好|决定|开始|认为|打|交|同意|表示|觉得|听|参加|到|推荐|接手|安排|提交|提醒|发言|同学|老师|师傅|教授|先生|女士|本人))')
GRAMMAR = re.compile(r'是[个在从]|那个|这个|什么|怎么|为什么|哪儿|多少|还是|没有|时候|一些|这样的|只有|有个|的话|可以|可能|已经|过了|应该|需要|觉得|知道|要做|把它|因为|所以|就是|你|我|咱|他们|她|^些|^着|^了|^的|^地$')
SAFETY = re.compile(r'[\dA-Za-z@#%/《》“”「」『』]|零|〇|[一二三四五六七八九十百千万亿两]|'
                    r'不|别|莫|没|未|否|勿|禁止|无需|拒绝|同意|处方|药物|过敏|权限|账户|金额|签字|人名|授权|赔偿|批复|剂量|合同|密码|付钱|转账|账号|保密|取消|结算|姓名|发票')
END = re.compile(r'[。！？!?；;\n]')
RESTRICT = re.compile(r'只用|简写|简称|保留|先叫|就叫|说法|叫法|就是叫|或者|一般叫|以外|只说|只念|各自|各有|不同|对应|换了|改了|另外|其他|两份|两件|另[一有]|其他|分开|有很多|有好多|本来|原文|人名|别动|改口|拼写|新旧|旧款|对照|对比|重新命名|重名|叫做|名叫|落款|同音|区分|单独|简短|刻意|原话|签收|药品|姓氏|外号|独立|谁说|费用|银行|名字|属于|这台和|代理商|代号|引号|听写|发给|交给|寄给|念成|听成|另算|打错|用词|例子|字谜|学号|专名|换成|关键词|撤销|不要|换个|报价|指令|原版|新版|新款|别的|是指|到底是|大概是|[《》“”「」『』@#%/"\n\rA-Za-z0-9]')
NO_EDIT = re.compile(
    r'(?:不要|不能|不得|不用|不准|不可|不想|不许|无需|勿|禁止|别|不可以|不允许|不需要|不必|请勿)'
    r'.{0,7}(?:补(?:全|字|充|齐|上|词|回|写)?|扩(?:充|展|写)?|添字|添词|加字|加词|改写|改动|替换|'
    r'修改|变更|润色|自动改|删[除掉改]|做改动|修订|动原|还原|整理|换成全称|写全|写完整|展开)|'
    r'照原[文样稿]|保留[全部原着每]|只录原|只记原|逐字|只[要想]?记原词|原封不动|一字不[改动漏]')
DISCONNECT = re.compile(
    r'收回|作废|说错了|换个话题|扯远了|另外一[个种批家]|刚说的不要|上面那[句段份]|不算数|'
    r'重新开始|前面那[句段份]|变更后|新版本|换[一张个批种]|又买|再买|再要[一两]|还有另|'
    r'不是同[一家]|不相干|无关|撤回|他已经撤了|别再提|旧的不用|不用上[一面次]|不同的事')
SUGGEST_VETO = re.compile(
    r'公司|集团|商号|商标|店名|分店|门牌|机构名|品牌|称呼|笔名|署名|昵称|街道|门市部|不同的|'
    r'讲的是|并非|不[想会能去看]|不对|不要|误会|两个|两样|前者|后者|反而|本来|正式名称|写着|缩写|别家|'
    r'品种|他说|她说|他说的|她说的|给谁|要搬了|各自|另算|姓|绰号|别名|去年.{0,40}今年')
TITLE = re.compile(
    r'老师|主任|经理|专家|大夫|护士|医生|教授|教练|先生|女士|小姐|阿姨|叔叔|老总|同学|师傅|局长|'
    r'队长|警官|经理|班长|同事|同伴|秘书|总监|组长|校长|院长|先生|同事|同姓|师兄|师姐|负责人')
TOPIC = re.compile(
    r'开头和结尾|短名字?|缩略|短称|简称|别名|字面|话题|另外|不要补|不.{0,3}补全|别做改动|作废|'
    r'专有名词|念.{0,3}台词|不再提|到此为止|换个|换了|重新开始|先不说|刚才说错|发音|绰号|昵称|'
    r'接下来念|那个已经|叫作|代称|原意|原话|完整保留|重说|速记|最后几字|按字|认错人')
BLOCKS = ('keepTerm', 'keepRecord', 'keepSpoken', 'keepProperName', 'keepScope',
          'keepPriorScope', 'keepLabel', 'keepIdentity', 'keepContrast', 'keepCritical',
          'keepShort', 'verbatim', 'keepRelation', 'keepRevisionPause', 'keepCompeting',
          'keepAnchor', 'keepHistory', 'keepLexical', 'keepSense')


def named(text, i):
    for pattern, group in ((NICK, 0), (PERSON, 1)):
        for m in pattern.finditer(text):
            if m.start(group) <= i < m.end(group):
                return True
    return False


def masked(editor, text, i, target):
    """Compare both readings with the disputed letter removed."""
    if not 2 <= len(text) <= 94 or not 0 <= i < len(text):
        return
    model = editor.semantic.load()
    ids = model.encode(text)
    before, after = ids[i + 1], model.encode(target)[1]
    if min(before, after) < 5 or before == after:
        return
    ids[i + 1] = 4
    row = model.predict([ids])[0][i].astype(np.float64)
    row -= np.logaddexp.reduce(row)
    return float(row[after] - row[before]), float(row[after])


def spelling(editor, text, prior, value, x, y):
    positions = [i for i, (a, b) in enumerate(zip(x, y)) if a != b]
    if len(positions) > 3:
        return False
    for i in positions:
        # Mark people on the surface string, before punctuation is removed.
        for surface in (text, value):
            if len(surface) > 480:
                return False
            n = 0
            for off, char in enumerate(surface):
                n += len(clean(char))
                if n > i:
                    if named(surface, off) and not (off>1 and surface[off-1] in "小老" and surface[off-2] in "棵只双件瓶本支台辆块部张颗座间册批片支台"):
                        return False
                    break
        known = lexical19.frequency(editor, x, i)
        other = lexical19.frequency(editor, y, i)
        match = lexical19.attested(x, y, i, i + 1, prior)
        if not match:
            # An isolated, high-confidence common word can be useful,
            # but never rewrite a name, ordinal, number or a known word.
            if (len(positions) != 1 or known or len(x) > 94 or
                    lexical19.VULNERABLE.search(text) or
                    SAFETY.search(x[max(0, i-1):i+2] + y[i]) or
                    i and x[i-1] in literalspan19.SURNAMES):
                return False
            prob = masked(editor, x, i, y[i])
            if not prob or prob[0] < 16 or prob[1] < -.25 or (other < 6 and prob[0] < 21):
                return False
        elif known >= 6 and other >= 6:
            # Two valid readings with only a shared initial are especially
            # likely to be two distinct words, e.g. occupations vs changes.
            if not guard.links(text, prior, i, i + 1, y[i]) and any(
                    editor.index.words.get(x[q:q+2], 0) >= 6 and
                    y[q:q+2] in clean(prior)+x[:max(0,i-1)] for q in (i-1,i) if q >= 0):
                return False
            if len(x) <= 94:
                prob = masked(editor, x, i, y[i])
                if not prob or prob[0] < 7 or prob[1] < -.65:
                    return False
    return True


def gain(scores):
    return sum(scores[2:]) - sum(scores[:2]) if scores else -1000.


def intact(editor, link, part):
    """Contrast a clipped compound against a valid shorter expression."""
    body, source, at, left, right, earlier = link
    if not min(left, right) or GRAMMAR.search(part):
        return True
    short = body[at-left:at+right]
    long = short[:left] + part + short[left:]
    idx = editor.index
    a = guard.prefix_evidence(idx, short, left)
    b = guard.suffix_evidence(idx, short, left)
    if idx.words.get(short, 0) >= 5:
        return True
    u = guard.joined(idx, long, left)
    v = guard.joined(idx, long, left + len(part))
    # A short form whose original neighbours are independently very
    # improbable in the clause and in isolation can be a damaged word.
    # This exception only applies to proposals already accepted by the
    # original context head, never to an ambiguous stand-alone noun.
    if (not idx.words.get(short,0) and not guard.joined(idx,short,left)
            and not TITLE.search(body+source) and not TOPIC.search(body+source)
            and 2<=len(part)<=8 and not SAFETY.search(long) and not RESTRICT.search(body+source)
            and not guard.NAMES.search(long) and not guard.opposed(source,body)
            and (left+right>=4 or not max(a,b) and max(u,v)>=9)):
        local = guard.local_score(editor,body,at,part)
        isolated = guard.local_score(editor,short,left,part)
        if (local and isolated and min(local[:2])<-9. and max(local[:2])<-5.
                and min(isolated[:2])<-8. and gain(local)>14. and gain(isolated)>12.
                and min(local[2:])>-.6 and min(isolated[2:])>-1.5):
            return False
        if (local and isolated and max(a,b)>=7 and min(a,b)<4 and min(u,v)>=5 and max(u,v)>=9
                and min(local[:2])<-14. and gain(local)>=15 and gain(isolated)>=4.8
                and max(local[2:])>-.3):
            return False
    if not earlier:
        # A later mention might simply be a more specific paraphrase.
        # Require breakage in the original, and an actual lexical repair.
        if max(u, v) < 7 or max(a, b) >= 7 and max(u, v) < 8:
            return True
        local = guard.local_score(editor, body, at, part)
        isolated = guard.local_score(editor, short, left, part)
        if (not local or not isolated or min(local[:2]) > -7. or gain(local)<8.
                or gain(isolated)<5. or left+right==2 and min(u,v)<6):
            return True
    # A previous full name cannot license lengthening an intact noun.
    if a >= 6 and b >= 6 and u < 6 and v < 6:
        return True
    if left == 1 and right == 1 and (a or b or guard.joined(idx, short, left)):
        return True
    if (a >= 7 and u < 4) or (b >= 7 and v < 4) or (left + right <= 3 and not max(u, v)):
        scores = guard.local_score(editor, body, at, part)
        if not scores:
            return True
        # The longer expression has to repair the word on at least one side.
        if max(u, v) < 5 and gain(scores) < (7.5 if a < 5 and left >= 2 else 11.):
            return True
        if (a >= 7 and u < 4 and right == 1 and
                (v < 5 or scores[1] > -7.5) and gain(scores) < 12.):
            return True
        if b >= 7 and v < 4 and gain(scores) < 4.5:
            return True
    return False


def supported(editor, text, prior, value, x, y):
    if len(x) == len(y):
        return spelling(editor, text, prior, value, x, y)
    i, j, k = changed_region(x, y)
    if i != j or not 1 <= k-i <= 8:
        return False
    part = y[i:k]
    source = guard.links(text, prior, i, j, part)
    return bool(source and not intact(editor, source, part))


def allowed(editor, text, prior, stats):
    if not 5 <= len(text) <= 480 or len(prior) > 384 or any(stats.get(k) for k in BLOCKS):
        return False
    if not prior and (len(text) < 11 or not END.search(text[:-1])):
        return False
    import polish19
    full = prior + '。' + text if prior else text
    return not (len(full) > 512 or RESTRICT.search(full) or TITLE.search(text) or TOPIC.search(full) or NO_EDIT.search(full) or polish19.multiple(text, prior)
                or any(p.search(full) for p in (polish19.LITERAL, polish19.SCOPE_BREAK,
                    refer19.SPEAKER, refer19.BLOCK, refer19.PAIR, literalspan19.EXACT,
                    relations19.LABEL, respect19.EXACT, lexical19.VULNERABLE))
                or respect19.different(text, prior) or relations19.distinction(text, prior)
                or polish19.separate_mentions(text, prior))


def two_sided(editor, src, t, p, n, j, left, right, short, term):
    idx = editor.index
    part = src[p:p+n]
    if (len(short) < 3 or max(left, right) < 2 or guard.joined(idx, short, left)
            or SAFETY.search(term) or GRAMMAR.search(term) or term[0] in refer19.BAD_FIRST
            or term[-1] in refer19.BAD_LAST or guard.NAMES.search(term)
            or guard.opposed(src,t) or idx.words.get(short, 0) or len(src)+len(t)>90
            or len(set(short)-refer19.COMMON)<3):
        return
    a = guard.joined(idx, term, left)
    b = guard.joined(idx, term, left+n)
    if max(a, b) < 7 or intact(editor, (t, src, j, left, right, True), part):
        return
    # No implicit "的", number, person or action. Both reconstructed
    # boundaries must work even with the original donor removed.
    for phrase, point in ((t, j), (short, left)):
        scores = guard.local_score(editor, phrase, point, part)
        if (not scores or gain(scores) < 12 or min(scores[:2]) > -8
                or max(scores[2] - scores[0], scores[3] - scores[1]) < 6):
            return
    if (a < 6 and guard.prefix_evidence(idx, short, left) >= 5 or
            b < 6 and guard.suffix_evidence(idx, short, left) >= 5):
        return
    return part


# Completion of a clipped noun at the end of a preceding clause. Avoid
# copying a predicate, a number or the qualifier of a different object.
NOMINAL_END = re.compile(
    r'(?:系统|设备|平台|材料|办法|清单|活动|基地|方案|记录|凭证|装置|协议|证书|课程|说明|报告|'
    r'数据|培训|工具|软件|资料|中心|项目|终端|工具|视频|读物|目录|流程|机器|技术|场地|器材|'
    r'功能|放映|仪器|产品|结构|模板|器具|程序|工程|线路|设施|代码|方法|合同|模型|管理|图鉴|手册|杂志|导览|地图|口袋|耳机|麦克风|档案|指数|'
    r'[站馆场园库班册盘架柜位机厅屏表器单量图会灯店卡房包套板件课片馆箱棚盒厅楼稿书仪车局点室门])$')
PREDICATE = re.compile(
    r'^(?:在|从|有|还|能|可以|怎么|什么|何时|哪里|在哪|何处|哪天|哪一|几[点时号]|太|真|'
    r'很|要|是|得|需|应该|刚|已|会|用|好|真|方便|能否|是否|上|里|里面|旁|下|背后|'
    r'后面|前面|背面|左侧|右侧|下方|底下|旁边|跟|和|周[一二三四五六日末]|每[天周月年]|今天|昨天|明天|晚上|中午|'
    r'上午|下午|开|图|长|能|的|到底|最近|现在|啥|什么时候|比较)')
ATTRIBUTE = re.compile(
    r'^(?:[一-鿿]{0,2}(?:数据|接口|名称|说明|记录|目录|声音|情况|材料|教程|计划|用法|功能|'
    r'地址|位置|细节|设备|程序|键盘|屏幕|图像|图标|名字|结构|时间|尺寸|封面|标题|主题|'
    r'入口|出口|插图|内容|型号|颜色|质量|外壳|电池|图纸|原理|参数|影像|列表|附件|'
    r'噪音|音量|能耗|耗电量|底座|电子版|纸质版|截图|电源|镜头|重量|手柄|按键|编号|'
    r'线缆|滤网|票价|照片|边框|有效期|速度|背景|温度|亮度|使用寿命|电机|按钮|格口|接口|开关|音效|色彩|风速仪|测量仪|传感器|扬声器|音响|显示屏|线路|插线|信号|指示灯|指针|导线|底板))')
BOUNDARY = re.compile(r'我|你|她|咱|他们|它|得去|把|已经|还有|准备|这样|然后|原来|大家|继续|下午|今天|时候|周末|'
                      r'人家|都在|一直|仍然|需要|出来|其中|那里|里面|上面|就是|拿到|才有|拿来|开了|通过|刚刚|'
                      r'如果|带着|可以|请|应该|刚才|特别|而且|单独|使用|为准|结论|[了着的吧吗嘛啊呢啥哪谁]|'
                      r'有点|最好|相关|属于|另|[给送寄告]我|去年|门口|以前|之前|还有|还有|提出|好像|因为')
UNSAFE_LEAD = re.compile(r'^(?:这些|这个|那个|那些|就是|那么|大家|今天|希望|现在|请问|应该|我们|你们|她们|他们|记得|我要|你说|刚才|刚刚|前面)')


DONOR_END = re.compile(
    r'(?P<noun>[一-鿿]{2,8}?)(?:有[个台张条本些]|是(?:借|从|上|刚|今|为|由)|'
    r'坏了|亮了|用了|丢了|弄脏了|已经|在维修|里有|能用|需要|要到|要在|位于|之前|前面|后面|旁边|里面|上方|靠近)')
COMPLETE = re.compile(
    r'(?:中心|系统|平台|基地|课程|报告|单元|团队|门口|时间|方案|技术|设备|大厅|教室|活动|学院|'
    r'老师|项目|培训|管理|记录|研究|资料|模型|文件|名单|昨天|明天|号码|地点|照片|数据|指令|'
    r'部门|办公室|公司|车站|汽车|手机|机器|学生|视频|机构|车间|地点|单位|方面|信息|产品|社团|'
    r'东西|会议|东西|软件|工作|大学|房间|地方|朋友|专家|先生|女士|展览|安排|效率|价格)$')


def tails(source, body):
    if len(body) < 5:
        return
    # Do not copy beyond a full stop. Only accept a complete noun on a
    # unique strong leading anchor and a complete predicate to its right.
    for span in fracture19.CLAUSE.finditer(body):
        clause = span[0]
        if len(clause) < 5:
            continue
        for off in range(3, min(11, len(clause)-1)):
            anchor = clause[off-3:off]
            if source.count(anchor) != 1 or body.count(anchor) != 1:
                continue
            if (len(set(anchor)-refer19.COMMON) < 2 or len(set(anchor))<3
                    or UNSAFE_LEAD.match(anchor) or COMPLETE.search(anchor)):
                continue
            tail = clause[off:]
            attr = bool(ATTRIBUTE.match(tail) and not re.match('^(?:的|用|要|能|有|得|在|是|都|和|从|让|跟|取|把|会|可|可以)', tail))
            if not attr and not PREDICATE.match(tail):
                continue
            before, _, after = source.partition(anchor)
            other = guard.PAUSE.split(after)[0]
            trimmed = DONOR_END.match(other)
            if trimmed and NOMINAL_END.search(trimmed['noun']):
                other = trimmed['noun']
            if (not 2 <= len(other) <= 8 or not re.fullmatch('[一-鿿]+', other)
                    or tail[0] == other[0] or not NOMINAL_END.search(other)
                    or BOUNDARY.search(other) or SAFETY.search(anchor+other)
                    or GRAMMAR.search(other) or len(set(other)) < 2
                    or anchor[-1] == other[0] or anchor[-1] == other[-1]
                    or any(other.endswith(tail[:n]) for n in range(1, min(len(tail), 4)+1))
                    or guard.NAMES.search(anchor+other) or guard.SITE.search(other)):
                continue
            prefix = guard.PAUSE.split(before)[-1]
            if guard.opposed(prefix+anchor+other, clause) or len(prefix+anchor+other) > 52:
                continue
            if off > 3 and clause[off-4] != prefix[-1:] and clause[off-4] not in '那这台套部个款位把份座件种张的用说从给看让找查问下':
                continue
            yield span.start()+off, clipped, (clause, off, other, attr)


def clipped(editor, clause, off, part, attr):
    """Independent masked read without the previous sentence.

    The left edge must not already form a word. Assess both the old
    boundary and the new one in the target clause. Permit the possessive
    particle only immediately before a noun denoting a component.
    """
    idx = editor.index
    if guard.joined(idx, clause, off) or guard.prefix_evidence(idx, clause, off) >= 5:
        return
    term = clause[:off] + part
    if (len(term) > 18 or named(clause, off-1) or named(term, off-1)
            or any(s in term for s in ('的', '说', '提出', '变成', '好像', '已经', '需要'))):
        return
    complete = part + ('的' if attr else '')
    if len(complete) > 8:
        return
    local = guard.local_score(editor, clause, off, complete)
    if local is None:
        return
    a, b, c, d = local
    join = guard.joined(idx, term, off)
    strong = join>=9 and a<=-10 and c-a>=6.5 and gain(local)>=12.
    broken = (join>=9 and a<=-4.8 and b<=-10 and c>=-.25 and d-b>=8. and gain(local)>=13)
    if not broken and (a > -7 or c < (-4. if strong else -2.5) or c-a < 6 or gain(local) < 8 or d-b < -.9):
        return
    # Require a lexical join or unequivocal evidence from the masks on
    # both sides. The copied first syllable must be predictable too.
    if len(set(clause[off-3:off])-refer19.COMMON)<3 and not (a<=-8 and gain(local)>=10 or broken):
        return
    if join < 6 and (c < -.25 or a > -12 or gain(local) < 13):
        return
    word_scores = guard.local_score(editor, term, off, '')
    if (not word_scores or word_scores[0] < -3 or word_scores[1] < -3
            or join < 6 and max(word_scores[:2]) < -.5):
        return
    if attr:
        if len(part) == 8 or guard.joined(idx, term + clause[off:], len(term)):
            return
        bridge = guard.local_score(editor, term + clause[off:], len(term), '的')
        if not bridge or gain(bridge) < -1.:
            return
    return complete


def windows(text, prior):
    # Only the very last turn is writable. Keep the original offsets.
    cuts = [m.end() for m in END.finditer(text) if len(text[m.end():].strip()) >= 4]
    pos = cuts[-1] if cuts else 0
    body = text[pos:]
    source = (prior + '。' + text[:pos])[-384:]
    if not 5 <= len(source) or not 4 <= len(body) <= 68:
        return
    # The fallback is restricted to recent context. More distant
    # matches must already have passed the dedicated long-context model.
    recent=[m.end() for m in END.finditer(source) if source[m.end():].strip()]
    if len(recent)>=2:
        source=source[recent[-2]:]
    proposals = list(fracture19.windows(source, body))
    if len(proposals) == 1:
        off, src, p, n, t, j, left, right, short, term = proposals[0]
        if source.count(term) == 1 and body.count(short) == 1:
            yield pos + off, two_sided, (src, t, p, n, j, left, right, short, term)
    if not proposals:
        for off, action, args in tails(source, body):
            yield pos + off, action, args


def extra(editor, text, prior, result):
    if not allowed(editor, text, prior, result[1]):
        return result
    import polish19
    items = list(windows(text, prior))
    if len(items) != 1:
        return result
    off, operation, args = items[0]
    part = operation(editor, *args)
    if not part:
        return result
    value = text[:off] + part + text[off:]
    if (not polish19.permit_identity(text, value) or polish19.competing(text, value, prior)
            or relations19.veto(text, value, prior)
            or guard.shorthand(editor, text, prior, value, result[1])):
        return result
    trace = dict(textRestored=1, textCharacters=len(part), textMulti=1, maskedSupport=1,
                 referenceCopy=1, externalContext=int(bool(prior)), doubleMask=1)
    return respect19.check(editor, text, prior, (value, trace))


def review(editor, text, prior, result):
    value, trace = result
    if (not isinstance(value, str) or not isinstance(prior, str) or not text.strip()
            or any(v and 'fallback' in k.lower() for k, v in trace.items())):
        return result
    full=prior[-384:]+'。'+text
    if NO_EDIT.search(full) or DISCONNECT.search(full):
        return (text, dict(keepRecord=1)) if value != text else result
    x, y = clean(text), clean(value)
    if x == y:
        if text != value:
            return result
        return extra(editor, text, prior, result)
    if not supported(editor, text, prior, value, x, y):
        held = text, dict(keepEvidence=1)
        return extra(editor, text, prior, held) if len(x) < len(y) else held
    return result

# The desktop already provides an opt-in correction dialog, with UTF-16
# offsets validated both before opening and after confirmation. The
# following fallback is deliberately absent from Editor.analyze().
OPPOSED = re.compile(
    r'同时|提到过|另|以外|各自|各有|两家|两个|其中|对照|区别|不对|改天|又买|打算买|还要买|'
    r'倒是|左[手边]|右[手边]|同样|[河路桥山][东西南北]|很多|好多|其他|上次|有个|搬了|没来|来了|'
    r'保险|收费|免费|投票|选举|新加|新开|下学期|上学期|去年|今年|去年|前年|明年|不同|已停|代表|'
    r'叫|写着|记着|两个|只说|保留|作废|不用|后来|短词|那是|但是|不是|女孩|男孩|另外|不同|'
    r'刚才|待定|还没决定|这些字|更正|改成|放弃|不想|不看|转述|重说|代替|是指|两者|'
    r'两样|前者|后者|说法|上午.{0,42}下午|昨天.{0,42}明天|(?:买的|用的|租的|要的)是|'
    r'公司|签字|合同|记录一下|打印|寄.{0,2}给|拿给|快递|寄走|药物|病历|看病|急救|'
    r'产品名|品牌|单独|不要|别|剂量|支付|机票|欠款|价格|开票|金额|号码|密码|转账|汇款|'
    r'负责人|用户|人工确认|账户|名字|新旧|新款|旧款|新装|处方|指标|指令|是否相同|'
    r'换个话题|必须|照旧|口令|公司|打款|授权|电源|开锁|报警|安全操作|机密|交易|确认后|费用')
NO_HUMAN = re.compile(r'小[王张李赵刘林许周吴郑孙杨]|老[王张李赵刘林许周吴郑孙杨]|父亲|母亲|爸爸|妈妈|'
                      r'哥哥|妹妹|姐姐|弟弟|朋友|朋友们|你家|我家|他家|她家|他们家|她的|他的|他们的|你们的|你买|我买|她买|他买')


def confirm(editor, text, history='', terms=()):
    """Offer exactly one citation, never an edited draft. Includes
    items withheld from automatic restoration as possible abbreviations.
    """
    import termreview19 as t
    import polish19
    import reported19
    if (not isinstance(text,str) or not isinstance(history,str) or terms or
            not 4<=len(text)<=94 or len(history)>94 or '\r' in text+history
            or 'context' not in editor.heads.text):
        return
    separator='。' if history and not t.EDGE.fullmatch(history[-1]) else ''
    raw=(history+separator+text).replace('\n','。')
    if (not 13<=len(raw)<=94 or not t.EDGE.search(raw) or reported19.retain(raw)
            or any(p.search(raw) for p in (NO_HUMAN, OPPOSED, TITLE, TOPIC, NO_EDIT, t.RECORD, RESTRICT, t.KEEP,
                    t.PERSON, t.HISTORY, t.FORBID, t.QUALIFIER, polish19.LITERAL,
                    polish19.CONTRAST, polish19.DISTINCT, polish19.VERSIONS, polish19.SCOPE_BREAK,
                    respect19.EXACT, guard.NAMES, refer19.PAIR, refer19.SPEAKER,
                    refer19.AGAINST, refer19.BLOCK))
            or len({m['owner'] for m in t.OWNED.finditer(raw)})>1
            or relations19.distinction(text,history) or respect19.different(text,history)):
        return
    # Require two common anchor pairs across clauses. The short form
    # and full form must both be literal and unambiguous.
    runs=list(t.CLAUSE.finditer(raw))
    banks=[{m[0][i:i+2] for i in range(len(m[0])-1)} for m in runs]
    if not any(len(a & b)>=2 for i,a in enumerate(banks) for b in banks[i+1:]):
        return
    shift=len(raw)-len(text)
    options=refer19.proposals(raw,editor.score('context',raw),editor.index,shift)
    if not options:
        return
    hit=options[0]
    if hit.mode!=1 or hit.confidence<.991 or hit.boundary<-.12:
        return
    a,d=hit.donor
    b,c=hit.removed
    i,j=hit.recipient
    full,short=raw[a:d],raw[i:j]
    if (not (a<b<c<d and i>=shift and min(b-a,d-c)>=2 and 2<=c-b<=8
             and 4<=len(short)<=12 and len(full)<=14 and raw[a:b]+raw[c:d]==short)
            or a<shift<d or raw.count(short)!=1 or raw.count(full)!=1
            or not t.JOIN.fullmatch(full) or len(set(short)-refer19.COMMON)<3
            or any(p.search(full) for p in (t.NOISE, refer19.RISK, guard.SITE, GRAMMAR))
            or guard.DELICATE.search(re.sub('无线|无人机','',full))
            or t.collision(raw,raw[a:b],raw[c:d],full)):
        return
    if (any(v.score>hit.score-2.0 and (v.donor,v.removed,v.recipient)!=
            (hit.donor,hit.removed,hit.recipient) for v in options[1:])):
        return
    origin=next((v for v in runs if v.start()<=a<d<=v.end()),None)
    changed=next((v for v in runs if v.start()<=i<j<=v.end()),None)
    if (not origin or not changed or origin is changed or guard.opposed(origin[0],changed[0])
            or t.LOCATION.search(origin[0]) and t.LOCATION.search(changed[0])):
        return
    # An object, artifact or institution is required. Do not offer to
    # expand a normal verb, ordinary action or a person's name.
    if (not NOMINAL_END.search(full)
            and not re.search(r'(?:配件|海报|手册|教程|套装|须知|展览|读本|路线图|笔记|教具|读物|配方|制品|样品|教材|'
                              r'计划|名单|摘要|剧本|图纸|作品|文件|指南|线|镜)$',full)):
        return
    prior=a<shift
    source=history if prior else text
    at=i-shift
    donor=a if prior else a-shift
    if text[at:at+len(short)]!=short or source[donor:donor+len(full)]!=full:
        return
    return dict(shorter=short,longer=full,location=t.index(text,at),donor=t.index(source,donor),
                prior=prior,confidence=round(float(hit.confidence),5))



