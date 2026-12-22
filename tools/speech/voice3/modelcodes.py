"""Spoken model designations. Only the local decoder can propose characters.

A public product context bounds what can leave this process. Suggestions
supply votes, never replacement text. Spacing alone cannot turn an acronym
into a number. Each utterance needs fresh, aligned acoustic evidence.
"""
from dataclasses import dataclass
import re
from unicodedata import normalize

import chipnames

# This is an outbound allowlist of *public anchors*, not a model catalogue.
# Unknown manufacturers can use a standard hardware prefix and its category.
BRANDS = (
    '小米', '苹果', '华为', '荣耀', '三星', '联想', '戴尔', '华硕', '惠普', '宏碁',
    '微星', '技嘉', '英伟达', '英特尔', '高通', '博通', '瑞昱', '联发科', '海思',
    '索尼', '尼康', '佳能', '富士', '松下', '徕卡', '大疆', '适马', '腾龙',
    '华擎', '华三', '锐捷', '思科', '中兴', '水星', '网件', '西数', '闪迪', '铠侠',
    '小米澎湃', '小米玄戒', '华为麒麟', '高通骁龙', '联发科天玑',
)
ALIASES = {'Apple':'苹果', 'NVIDIA':'英伟达', 'Xiaomi':'小米', 'Intel':'英特尔',
           'Sony':'索尼', 'Canon':'佳能', 'Nikon':'尼康', 'Realtek':'瑞昱'}
SERIES = {'澎湃':'小米', '玄戒':'小米', '麒麟':'华为', '骁龙':'高通', '天玑':'联发科'}
PREFIX = {'RTX':'显卡', 'GTX':'显卡', 'RX':'显卡', 'RTL':'网卡', 'BCM':'芯片',
          'IPQ':'芯片', 'QCA':'芯片', 'MT':'芯片'}
TOPICS = (
    '信号增强芯片', '电池管理芯片', '充电芯片', '快充芯片', '芯片', '处理器', '显卡',
    '加速卡', '计算卡', '主板', '网卡', '路由器', '交换机', '相机', '微单', '镜头', '传感器',
    '手机', '平板', '手表', '耳机', '笔记本', '显示器', '固态硬盘', '硬盘', '无人机',
)


def _choices(words):
    return '(?:'+'|'.join(map(re.escape, sorted(words, key=len, reverse=True)))+')'


BRAND = re.compile(_choices((*BRANDS, *ALIASES)), re.I)
ENGLISH = re.compile(r'(?<![A-Za-z])'+_choices(ALIASES)+r'(?![A-Za-z])', re.I)
TOPIC = re.compile(_choices(TOPICS))
SERIES_END = re.compile(_choices(SERIES)+r'\s*$')
# No bare arbitrary Chinese names, sentence fragments or long identifiers.
PUBLIC = re.compile(_choices((*BRANDS, *SERIES, *sorted(set(PREFIX.values()))))+
                    r'(?:[A-Z][A-Z0-9]{1,8}|[A-Z][A-Z0-9]'+TOPIC.pattern+r')')
ACRONYMS = frozenset(('CPU','GPU','NPU','PCIE','PCI','API','USB','BIOS','UEFI','LAN','WIFI','HDMI'))
LITERAL = re.compile(
    r'字母|英文|大写|小写|大小写|只读|原样|逐个|拼读|保留|照着|读成|不要改|别改|'
    r'缩写|全称|战队|比赛|队名|电竞队|编号|代号|序号|批号|序列|订单|车牌|验证码')
CONFLICT = re.compile(r'不是|而非|并非|不对|说错|口误|更正|改成|打错|纠正|不要换|不要搜|别搜')
DIGITS = '零〇一二三四五六七八九幺'
TABLE = str.maketrans(DIGITS, '001234567891')
LETTER = 'A-Za-zＡ-Ｚａ-ｚ'
UNIT = LETTER+'0-9０-９'+DIGITS
DOTTED = re.compile(rf'(?<![{UNIT}_.－-])[{LETTER}](?:[.．][{LETTER}]){{2}}(?![{UNIT}_.－-])')
TOKEN = re.compile(rf'(?<![{UNIT}_.-])[{LETTER}](?:[ \t　]{{0,3}}[{UNIT}]){{1,8}}'
                   rf'(?![ \t　]{{0,3}}[{UNIT}_]|[-－+/]|[.．点][{UNIT}])')
# A letter prefix, a decimal run and an optional revision, e.g. A7M3.
SHAPE = re.compile(r'([A-Z]{1,4})([0-9]{1,5})(?:[A-Z]{1,2}[0-9]{0,2})?')
BOUNDARY = re.compile(r'^[ \t　]*(?:$|[。！？!?，,、；;：:\n]|'+TOPIC.pattern+
                      r'|系列|型号|性能|参数|平台|版本|售价|价格|搭载|对比|使用|有什么|是|不是|而非|这款|这张|的|和|与|跟|以及|还有|还是|相比|怎么样)')
SPACE = re.compile(r'[ \t　]')
PUNCT = re.compile(r'[\s，,。！？!?、；;：:]')


def _code(text):
    return SPACE.sub('', normalize('NFKC', text)).replace('.', '').upper().translate(TABLE)


def _context(text, m):
    left = re.split(r'[。！？!?；;\n，,]', text[max(0, m.start()-26):m.start()])[-1]
    right = re.split(r'[。！？!?；;\n，,]', text[m.end():m.end()+20])[0]
    topic = TOPIC.search(right) or TOPIC.search(left)
    series = SERIES_END.search(left)
    brands = list(BRAND.finditer(left))
    brand = ''
    if brands:
        hit = brands[-1]
        brand = next((v for k, v in ALIASES.items() if k.lower()==hit[0].lower()), hit[0])
        gap = left[hit.end():].strip()
        if series and brand == SERIES[series[0].strip()]:
            brand += series[0].strip()
            gap = left[hit.end():series.start()].strip()
        # Do not bind an arbitrary string merely because a vendor occurred
        # somewhere in the same sentence.
        gap = TOPIC.sub('', gap)
        if not re.fullmatch(r'(?:的|这款|型号|是|叫|自研|为|用|[：:\s])*', gap):
            brand = ''
    if not brands and series and (topic or (not left[:series.start()].strip() and not right.strip())):
        family = series[0].strip()
        brand = (SERIES[family] if SERIES[family] in right else '') + family
    # A standalone family name is a public anchor. Only use its general
    # category to verify a result. Never add a vendor to an unqualified query.
    category = topic[0] if topic else ''
    if not category and brand.endswith(tuple(SERIES)):
        category = '芯片'
    return brand, category


def _spans(text):
    if not re.search(r'[a-zA-ZＡ-Ｚａ-ｚ]', text) or LITERAL.search(text) or chipnames.AS_WRITTEN.search(text):
        return
    previous = None
    # Treat an English brand as context, never as part of a spaced code.
    masked = ENGLISH.sub(lambda m: ' '*len(m[0]), text)
    # The recognizer can punctuate three separately spoken letters. Keep
    # offsets and original spelling intact, excluding file names and decimals.
    masked = DOTTED.sub(lambda m: re.sub('[.．]', ' ', m[0]), masked)
    for m in TOKEN.finditer(masked):
        if not BOUNDARY.match(text[m.end():]) or chipnames.AFTER.match(text[m.end():]):
            continue
        code = _code(m[0])
        if code in ACRONYMS:
            continue
        brand, topic = _context(text, m)
        if previous and re.fullmatch(r'\s*(?:和|与|、|以及|跟|还是|对比|[，,]不是)\s*', text[previous[0]:m.start()]):
            brand, topic = previous[1:]
        prefix = re.match(r'[A-Z]+', code)[0]
        if not brand and prefix in PREFIX and topic == PREFIX[prefix]:
            brand = topic
        if brand and (topic or brand.endswith(tuple(SERIES))):
            previous = (m.end(), brand, topic)
            yield m, code, brand, topic


def render(text):
    """Render digits actually spoken in product context, never infer a missing one."""
    parts = []
    offset = 0
    for m, code, _, _ in _spans(text):
        shape = SHAPE.fullmatch(code)
        if not shape or shape[1] in ACRONYMS or not any(c in DIGITS for c in m[0]):
            continue
        # Leave hyphenation and established GPU spacing to their own renderer.
        if code.startswith(('RTX', 'GTX')) or re.fullmatch(r'I22[56](?:V|IT|LM)', code):
            continue
        parts.extend((text[offset:m.start()], code))
        offset = m.end()
    return ''.join(parts)+text[offset:] if parts else text


def signature(text):
    """Keep repeated codes and their order even in a negative comparison."""
    keys = {code for _,code,_,_ in _spans(text)
            if SHAPE.fullmatch(code) or (len(code)<=3 and code.isalpha())}
    if not keys:
        return None
    pattern = re.compile(r'(?<![A-Z0-9])'+_choices(sorted(keys))+r'(?![A-Z0-9])')
    def sequence(s):
        return tuple(pattern.findall(_code(s)))
    original = sequence(text)
    return lambda edited: sequence(edited)==original


@dataclass(frozen=True)
class Model:
    start: int
    raw: str
    brand: str
    topic: str
    original: str
    proposed: str

    @property
    def queries(self):
        # Two-letter strings collide with everyday abbreviations or unrelated
        # services. Use the same public category for both controls.
        suffix = self.topic if len(self.original)==2 else ''
        return self.brand+self.original+suffix, self.brand+self.proposed+suffix

    def substitute(self, text):
        if text[self.start:self.start+len(self.raw)] != self.raw:
            return text
        return text[:self.start]+self.proposed+text[self.start+len(self.raw):]


def suspect(text, terms=()):
    """One plausible sound substitution per utterance. Never edit a digit."""
    if not re.search(r'[EOＥＯeoｅｏ]', text) or CONFLICT.search(text):
        return None
    items = []
    for m, code, brand, topic in _spans(text):
        if code.isalpha() and not m[0].isupper():
            continue
        if len(code) > 9 or len(re.findall(r'\d',code)) > 4:
            continue
        for i, ch in enumerate(code):
            if not i or ch not in 'EO':
                continue
            # O can be a zero only *inside* an existing decimal run. Never
            # convert a family-initial letter, nor turn a zero into an O.
            if ch == 'O' and (not code[i-1].isdigit() or not code[i+1:i+2].isdigit()):
                continue
            other = code[:i]+('1' if ch=='E' else '0')+code[i+1:]
            if not SHAPE.fullmatch(other):
                continue
            if code.isalpha() and (i != 1 or len(code)>3):
                continue
            if any(_code(t) in code or _code(t) in other for t in terms if t):
                return None
            item = Model(m.start(), text[m.start():m.end()], brand, topic, code, other)
            if all(PUBLIC.fullmatch(q) for q in item.queries):
                items.append(item)
    return items[0] if len(items)==1 else None


def _compact(text):
    return PUNCT.sub('', normalize('NFKC',text)).upper()


def _prefix_evidence(item, left, right, pcm, decode):
    """Check the ambiguous syllable *before* the next letter biases ASR.

    Proportional timing only proposes cut points. It never supplies a digit.
    The original and slightly slowed clips must reproduce the entire
    left context and stop on the same number. A blank original cannot
    be outvoted by speed variants, even when both hear a number.
    """
    import numpy as np
    samples = np.abs(np.frombuffer(pcm, '<i2').astype(np.int32))
    if len(samples)<3840:
        return 0
    active = np.flatnonzero(samples>max(150, int(np.percentile(samples[::8],97)*.02)))
    if not active.size:
        return 0
    start, stop = int(active[0]), int(active[-1])+1
    duration = (stop-start)/(len(left)+len(item.original)+len(right))
    if not 1200<=duration<=10400:
        return 0
    index = next(i for i,pair in enumerate(zip(item.original,item.proposed)) if pair[0]!=pair[1])
    stem = left+item.original[:index]
    wanted = item.proposed[index]

    from audio18 import views

    def prefix(fraction):
        end = int(start+(len(stem)+fraction)*duration)
        if end<3840:
            return 0
        clips = iter(views(pcm[:end*2]))
        for view in range(2):
            heard = _compact(decode(next(clips)))
            if not heard.startswith(stem):
                return 0
            if view==0 and len(heard)>len(stem)+1:
                return -1  # The following sound is already present.
            if len(heard)!=len(stem)+1 or heard[-1].translate(TABLE)!=wanted:
                return 0
        if not right:
            # At the end of an utterance the vowel may be drawn out. A
            # short continuation can expose a clearly spoken letter. Use
            # it only as a veto, never to manufacture a positive vote.
            later = _compact(decode(pcm[:2*(end+int(duration*.10))]))
            if not later.startswith(stem) or later[len(stem):].translate(TABLE) not in (
                    '', wanted, item.proposed[index:]):
                return 0
        return 1

    # A trailing syllable tends to have more room than one embedded in a
    # phrase. If the next sound leaked in, back off by half a syllable once.
    fraction = .25 if right and len(left)>3 else .60
    result = prefix(fraction)
    if result<0:
        return int(bool(right) and prefix(fraction-.55)==1)
    return result


def acoustic(item, text, pcm, decode):
    """2 = two complete reads, 1 = two prefixes, 0 = no acoustic support."""
    left = _compact(text[:item.start])
    right = _compact(text[item.start+len(item.raw):])
    if item.original.isalpha() and not item.proposed[-1].isdigit():
        return _prefix_evidence(item,left,right,pcm,decode)
    from audio18 import views
    _,first,second = views(pcm)
    for view in (first,second):
        heard = _compact(decode(view))
        if not heard.startswith(left) or not heard.endswith(right):
            return 0
        if heard[len(left):len(heard)-len(right)].translate(TABLE)!=item.proposed:
            return 0
    return 2


# Short labels can be formatted deterministically. Match both sides of
# the model separately so deleting the model cannot join two unrelated
# fragments. Leave open-ended prose, negation and revisions to the editor.
LABEL = re.compile(BRAND.pattern+'|'+TOPIC.pattern+'|'+_choices(SERIES)+
                   r'|的|自研|采用|使用|搭载|选用|配备|型号|叫做?|名为|[这那](?:一?[款台张颗部枚代]|次)?'
                   r'|测试|对比|介绍|了解|查看|一下|我|在|是|用|[ \t　]',re.I)


def label(text):
    if len(text)>42:
        return False
    spans = list(_spans(text))
    if len(spans)!=1:
        return False
    m,code,_,_ = spans[0]
    if not (SHAPE.fullmatch(code) or (code.isalpha() and len(code)<=3 and m[0].isupper())):
        return False
    left,right = text[:m.start()],text[m.end():].removesuffix('。')
    return not LABEL.sub('',left) and not LABEL.sub('',right)


def vote(item, query, rows):
    """Only count distinct, strictly delimited product names. Fail closed."""
    if not isinstance(rows,(tuple,list)) or not rows:
        return None
    names = set()
    contextual = False
    valid = False
    for answer in rows[:10]:
        if not isinstance(answer,str) or len(answer)>100:
            continue
        row = SPACE.sub('', normalize('NFKC',answer)).upper()
        if not re.fullmatch(r'[一-鿿A-Z0-9，。？、,.?（）()\-]+', row):
            continue
        valid |= row.startswith(item.brand)
        if not row.startswith(query):
            continue
        after = row[len(query):]
        if after and re.match(r'[A-Z0-9]|[.+-][A-Z0-9]', after):
            continue
        names.add(row)
        contextual |= bool(item.topic) and (item.topic in after[:10] or query.endswith(item.topic))
    return (len(names), contextual) if valid else None


def consensus(votes):
    """Two providers for each spelling. A missing control is not a negative."""
    if len(votes)!=4 or not all(votes):
        return 0
    original, proposed = votes[:2], votes[2:]
    if any(count for count, _ in original):
        return 0
    if not all(count for count, _ in proposed) or sum(count for count, _ in proposed)<3:
        return 0
    if all(context and count>=2 for count, context in proposed):
        return 2
    return 1
