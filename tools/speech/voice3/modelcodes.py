"""Spoken model designations. Only local evidence can propose characters.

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
PLACES = '十百千'
NUMBER = re.compile('[0-9'+DIGITS+PLACES+']+')
LETTER = 'A-Za-zＡ-Ｚａ-ｚ'
UNIT = LETTER+'0-9０-９'+DIGITS+PLACES
# Letter names that may end in the same close vowel as Mandarin yi.
# A standalone E, a leading letter, or an explicit digit is never scored.
BLEND = re.compile(r'[BCDGPTVZ]E[A-DF-Z]')
# A falling glide can also be split into an L or O before the last
# consonant. This form needs two local numeric reads *before* any lookup.
GLIDE = re.compile(r'[BCDGPTVZ][LO][A-DF-Z]')
DOTTED = re.compile(rf'(?<![{UNIT}_.－-])[{LETTER}](?:[.．][{LETTER}]){{2}}(?![{UNIT}_.－-])')
TOKEN = re.compile(rf'(?<![{UNIT}_.-])[{LETTER}](?:[ \t　]{{0,3}}[{UNIT}]){{1,8}}'
                   rf'(?![ \t　]{{0,3}}[{UNIT}_]|[-－+/]|[.．点][{UNIT}])')
# A letter prefix, a decimal run and an optional revision, e.g. A7M3.
SHAPE = re.compile(r'([A-Z]{1,4})([0-9]{1,5})(?:[A-Z]{1,2}[0-9]{0,2})?')
BOUNDARY = re.compile(r'^[ \t　]*(?:$|[。！？!?，,、；;：:\n]|'+TOPIC.pattern+
                      r'|系列|型号|性能|参数|平台|版本|售价|价格|搭载|对比|使用|有什么|是|不是|而非|这款|这张|的|和|与|跟|以及|还有|还是|相比|怎么样)')
SPACE = re.compile(r'[ \t　]')
PUNCT = re.compile(r'[\s，,。！？!?、；;：:—]')


def _code(text):
    compact = SPACE.sub('', normalize('NFKC', text)).replace('.', '').upper()
    if any(ch in compact for ch in PLACES):
        # Use the same place-value rules as spoken network and GPU codes.
        # An ambiguous reading such as 一百二 must not be truncated to 12.
        from notation import number
        def decimal(m):
            value = number(m[0])
            return value if value and value.isdecimal() else m[0]
        compact = NUMBER.sub(decimal, compact)
    return compact.translate(TABLE)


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
        if series and TOPIC.search(gap):
            gap = gap.removesuffix('——')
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


def _local_label(text, match, code):
    """Short unambiguous numeric labels can be typeset without a search."""
    shape = SHAPE.fullmatch(code)
    if not shape or shape[1] in ACRONYMS:
        return False
    before = text[:match.start()].strip()
    after = text[match.end():].rstrip('。！？!? \t　').strip()
    if not after and BRAND.fullmatch(before):
        return True
    if not after and match[0].isupper() and re.fullmatch(
            r'(?:手机|电脑|网卡)?(?:芯片|处理器)[一-鿿]{2}', before):
        # The product family may itself be misspelled. A category before
        # the name still permits formatting digits that were actually said.
        return True
    if before and after or not match[0].isupper():
        return False
    if (before or after) and not TOPIC.fullmatch(before or after):
        return False
    # A single letter and one number, or a free-form word, is too weak
    # without a brand/category. Do not infer which letter was spoken.
    return (shape[1] in PREFIX or
            (len(shape[1]) == 1 and (len(code) >= 3 or bool(before or after))))


def _spans(text, *, local=False):
    if not re.search(r'[a-zA-ZＡ-Ｚａ-ｚ]', text) or LITERAL.search(text) or chipnames.AS_WRITTEN.search(text):
        return
    # A single period at the end of a spoken label is punctuation. Retain
    # interior stops so that extensions, decimals and URLs stay ineligible.
    if text.endswith(('.', '．')):
        text = text[:-1]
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
        if (brand and (topic or brand.endswith(tuple(SERIES)))) or (local and _local_label(text, m, code)):
            previous = (m.end(), brand, topic)
            yield m, code, brand, topic


# A speaker can disambiguate a model locally by saying the word for
# "digit" between two initials. This is formatting, never a search hint.
EXPLICIT_DIGIT = re.compile(
    rf'(?<![{UNIT}_.-])([A-Z])[ \t　]{{0,3}}数字[ \t　]{{0,3}}'
    rf'([0-9{DIGITS}](?:[ \t　]{{0,3}}[0-9{DIGITS}]){{0,3}})'
    rf'[ \t　]{{0,3}}([A-Z])(?![{UNIT}_.-])')

_PUBLIC_WORD = re.compile(
    r'([ \t　]*' + _choices((*BRANDS, *SERIES)) + r'[ \t　]*)[，,]?[ \t　]*'
    rf'([A-Z])[ \t　]{{0,3}}数字[ \t　]{{0,3}}([0-9{DIGITS}])'
    r'[ \t　]{0,3}([A-Z])', re.I | re.ASCII)


def _explicit(text):
    if len(text) > 42 or text.count('数字') != 1 or LITERAL.search(text) or CONFLICT.search(text):
        return text
    body = text[:-1] if text.endswith(('.', '．', '。')) else text
    # ASR case and a pause after the manufacturer do not change a
    # literally spoken digit. Never uppercase bare variables or prose.
    public = _PUBLIC_WORD.fullmatch(body)
    if public:
        return public[1]+public[2].upper()+_code(public[3])+public[4].upper()+text[len(body):]
    m = EXPLICIT_DIGIT.search(body)
    if not m:
        return text
    # Only a complete standalone designation. A definition, protected
    # spelling or ordinary sentence about a number must remain intact.
    code = m[1]+_code(m[2])+m[3]
    candidate = text[:m.start()]+code+text[m.end():]
    if not label(candidate):
        return text
    return candidate


def render(text):
    """Render digits actually spoken in product context, never infer a missing one."""
    if '数字' in text:
        text = _explicit(text)
    parts = []
    offset = 0
    for m, code, _, _ in _spans(text, local=True):
        shape = SHAPE.fullmatch(code)
        if not shape or shape[1] in ACRONYMS:
            continue
        spoken = any(c in DIGITS+PLACES for c in m[0])
        if not spoken and not (SPACE.search(m[0]) and m[0].isupper()
                               and (_local_label(text, m, code) or re.search(r'\d\s+\d', m[0]))):
            continue
        # Leave hyphenation and established GPU spacing to their own renderer.
        if code.startswith(('RTX', 'GTX')):
            if not re.fullmatch(r'[RG]TX[1-8]\d{3}', code):
                continue
            code = code[:3]+' '+code[3:]
        elif re.fullmatch(r'I22[56](?:V|IT|LM)', code):
            code = code[:4]+'-'+code[4:]
        parts.extend((text[offset:m.start()], code))
        offset = m.end()
    return ''.join(parts)+text[offset:] if parts else text


def signature(text):
    """Keep repeated codes and their order even in a negative comparison."""
    keys = {code for _,code,_,_ in _spans(text, local=True)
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
    if not re.search(r'[EOLＥＯＬeoｅｏ]', text) or CONFLICT.search(text):
        return None
    items = []
    for m, code, brand, topic in _spans(text):
        if any(c in m[0] for c in PLACES):
            continue  # local formatting never enlarges the outbound alphabet
        if code.isalpha() and not m[0].isupper():
            continue
        if len(code) > 9 or len(re.findall(r'\d',code)) > 4:
            continue
        # Only an entire, final product label can initiate this check.
        # Do not use it inside prose, URLs, revisions or bare acronyms.
        glide = (GLIDE.fullmatch(code) and not text[m.end():].strip('。．. ') and label(text))
        for i, ch in enumerate(code):
            if not i:
                continue
            if ch == 'E' or (glide and i == 1):
                digit = '1'
            elif ch == 'O' and code[i-1].isdigit() and code[i+1:i+2].isdigit():
                # Only a letter *within* a decimal run can represent zero.
                digit = '0'
            else:
                continue
            other = code[:i]+digit+code[i+1:]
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
    return PUNCT.sub('', normalize('NFKC',text)).removesuffix('.').upper()


ROMAN_LABEL = re.compile(r'([A-Z][a-z]{3,9}) +([A-Z] +E +[A-Z])[.。]?')


def roman_label(text, lexicon):
    """An entire spelled label whose family has one exact public reading.

    No fuzzy English matching, open-ended Han names or missing letters.
    This is only a request for local replay, never a web query on its own.
    """
    m = ROMAN_LABEL.fullmatch(text)
    if not m:
        return None
    code = _code(m[2])
    if not BLEND.fullmatch(code):
        return None
    readings = getattr(lexicon, 'primary', {})
    names = [name for name in SERIES if all(readings.get(ch) for ch in name)
             and ''.join(readings[ch] for ch in name) == m[1].lower()]
    if len(names) != 1:
        return None
    return names[0] + code


LOWER_LABEL = re.compile(
    r'('+_choices((*SERIES, *(w for w in BRANDS if w.endswith(tuple(SERIES)))))+
    r')[ \t　]{0,3}([a-z]{3})[.。]?')
SPELLED_END = r'[ \t　]{0,3}[A-Z](?:[.． ]{1,3}[A-Z]){2}[.。]?'


def initial_label(text, lexicon):
    """Nominate a public label for two local checks, never a lookup."""
    match = LOWER_LABEL.fullmatch(text)
    if match and BLEND.fullmatch(match[2].upper()):
        return match[1]+match[2].upper()
    return roman_label(text, lexicon)


def heard_label(label, reads, *, spelled=False):
    """The two reads must spell the same Chinese family AND all initials."""
    if len(reads) != 2 or any(_code(s.removesuffix('。')) != label for s in reads):
        return None
    # Lower-case words can be prose. Both fresh reads must explicitly
    # spell out every letter before any public query is permitted.
    if spelled and not all(re.fullmatch(re.escape(label[:-3])+SPELLED_END, s) for s in reads):
        return None
    return suspect(label)


FAMILY_LABEL = re.compile(
    r'(?P<context>(?:手机|电脑|网卡)?(?:芯片|处理器))?'
    r'(?P<family>[一-鿿]{2})[ \t　]*(?P<code>'+TOKEN.pattern+r')。?')


def family_candidate(text, lexicon):
    """Look for a misheard series name next to an explicit number.

    Only whole short labels are eligible. The reading index can nominate
    a name for local replay, never change or complete the designation.
    """
    if (len(text)>36 or LITERAL.search(text) or chipnames.AS_WRITTEN.search(text)
            or not hasattr(lexicon, 'same_sound')):
        return None
    m = FAMILY_LABEL.fullmatch(text)
    if not m or m['family'] in SERIES or not m['code'].isupper():
        return None
    code = _code(m['code'])
    if not SHAPE.fullmatch(code):
        return None
    names = []
    for name in SERIES:
        a, b = m['family']
        if not lexicon.same_sound(a, name[0]):
            continue
        if not lexicon.same_sound(b, name[1]):
            # A missing or added nasal ending is only worth checking with
            # an explicit product category. Both reads must still be exact.
            sounds = getattr(lexicon, 'primary', {})
            first, second = sounds.get(b), sounds.get(name[1])
            if not m['context'] or not first or not second:
                continue
            def oral(phone):
                return re.sub(r'([iu])an$', r'\1e', phone)
            if first==second or oral(first)!=oral(second):
                continue
        names.append(name)
    if len(names)!=1:
        return None
    return (m['context'] or '')+names[0]+code, bool(m['context'])


def confirm_family(text, candidate, reads):
    """Only a spelling heard twice in full can replace the original family."""
    wanted, _ = candidate
    if len(reads)!=2 or any(_code(s.removesuffix('。'))!=wanted for s in reads):
        return text
    return wanted+('。' if text.endswith('。') else '')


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


# Whole public labels only. This is intentionally narrower than TOKEN:
# two bare letters in prose, mixed languages, and digits stay untouched.
_FINAL = re.compile(
    r'[ \t　]*(' + _choices((*BRANDS, *SERIES)) + r')[ \t　]*'
    r'([BCDGPTVZ](?:[.． \t　]{0,3}[E1])?[.． \t　]{0,3}[A-DF-Z])'
    r'[ \t　]*[。．.,，、\n]?[ \t　]*')


def _labels(text, *, printed=False):
    if len(text) > 84:
        return ()
    matches = []
    prior = None
    pos = 0
    while pos < len(text):
        m = _FINAL.match(text, pos)
        if not m or len(matches) >= 4 or (not printed and '1' in m[2]):
            return ()
        code = _code(m[2])
        identity = m[1], code[0], code[-1]
        if matches and (identity != prior or not re.search(r'[。．.,，、\n][ \t　]*$', matches[-1][0])):
            return ()
        prior = identity
        matches.append(m)
        pos = m.end()
    return tuple(matches)


def _ending(text, pcm):
    match = _FINAL.fullmatch(text)
    if match:
        from codeaudio import ending
        return ending(pcm, len(match[1]))
    return None


def _held_digit(pcm, bounds, target, decode):
    # Require two complete identical prefixes. A weakly voiced final
    # consonant at one cut must not supply a missing digit.
    _, start, end = bounds
    cuts = (.95, 1.) if bounds[0] == 'held' else (.90, .95)
    if bounds[0] == 'dip':
        from codeaudio import isolate
        pcm, start, end = isolate(pcm, bounds, long_lead=True)
    for fraction in cuts:
        stop = int(start+fraction*(end-start))
        if _compact(decode(pcm[:2*stop])).translate(TABLE) != target:
            return False
    return True


@dataclass(frozen=True)
class LabelRepair:
    # An empty query means local-only. Otherwise resolve the heard public
    # spelling first and apply the prepared changes only after consensus.
    text: str
    code: str
    query: str = ''
    item: Model = None


# The word for "digit" can disambiguate yi/E, but is never by itself
# sufficient to rewrite a letter. Restrict this to one public label.
_MARKED = re.compile(
    r'[ \t　]*(' + _choices((*BRANDS, *SERIES)) + r')[ \t　]*'
    r'(([A-DF-Z])[ \t　]{0,3}数字[ \t　]{0,3}E[ \t　]{0,3}([A-DF-Z]))'
    r'[ \t　]*[。．.]?[ \t　]*', re.I | re.ASCII)


def _marked_digit(match, pcm, decode):
    from audio18 import activity, views
    if not 16000 <= len(pcm) <= 7*32000 or len(pcm)%2 or activity(pcm) < 4:
        return None
    base, _, initial, final = match.groups()
    prefix = base+initial.upper()+'数字'
    suffix = final.upper()
    query = base+initial.upper()+'E'+suffix
    item = suspect(query)
    if not item:
        return None
    # Even several short cuts can hear yi in a spelled E. Require the
    # marker and both letters on two complete reads. At least one must
    # contain the actual number before we ask for both public spellings.
    original = prefix+'E'+suffix
    numeric = prefix+'1'+suffix
    _, slow, fast = views(pcm)
    heard = False
    for clip in (slow, fast):
        text = _compact(decode(clip)).translate(TABLE)
        if text not in (original, numeric):
            return None
        heard |= text == numeric
    if heard:
        return LabelRepair(_replace_label(match, item.proposed), item.proposed, query, item)
    return None


def _restore_pair(pcm, bounds, anchor, pair, decode):
    from codeaudio import isolate, slow_vowel
    kind = bounds[0]
    if kind not in ('short', 'letter'):
        return None
    e = anchor+pair[0]+'E'+pair[-1]
    digit = anchor+pair[0]+'1'+pair[-1]
    _, start, end = bounds
    if kind == 'letter':
        for factor in (1.5, 1.75):
            view = slow_vowel(pcm, start, end, factor)
            if not view or _compact(decode(view)).replace('.', '').translate(TABLE) != e:
                return None
        return e

    # Two complete reads must retain both outer letters. Require the
    # number in two independent views, including at least one prefix.
    pcm, start, end = isolate(pcm, bounds)
    wide = slow_vowel(pcm, start, end, 2.25)
    if not wide:
        return None

    def prefix(clip, fraction):
        if not clip:
            return ''
        enlarged = end+(len(clip)-len(pcm))//2
        stop = int(start+fraction*(enlarged-start))
        return _compact(decode(clip[:2*stop])).translate(TABLE)

    first = prefix(slow_vowel(pcm, start, end, 2.), .90)
    if first not in (digit[:-1], digit[:-2]):
        return None
    clipped = first == digit[:-2]
    if clipped and prefix(wide, .94) != digit[:-1]:
        return None
    numeric = 1
    for view in (wide, slow_vowel(pcm, start, end, 1.75)):
        if not view:
            return None
        full = _compact(decode(view)).replace('.', '').translate(TABLE)
        if full not in (e, digit):
            return None
        numeric += full == digit
    if numeric < 2 and (clipped or prefix(wide, .94) != digit[:-1]):
        return None
    return digit


def repair_labels(matches, pcm, decode):
    """Resolve isolated omissions and strictly repeated labels.

    All repeats must have their own matching audio. A digit in one speech
    segment cannot override a spoken E or a two-letter label elsewhere.
    """
    from codeaudio import blended_vowel, ending, repeat_clips
    if not matches:
        return None
    first = matches[0]
    if len(matches) == 1 and first.re is _MARKED:
        return _marked_digit(first, pcm, decode)
    base = first[1]
    raw = _code(first[2])
    middle = raw[0]+'E'+raw[-1]
    query = base+middle
    item = suspect(query)
    if not item:
        return None
    clips = (pcm,) if len(matches) == 1 else repeat_clips(pcm, len(matches))
    if not clips:
        return None
    kinds = [ending(clip, len(base)) for clip in clips]
    if all(_code(m[2]) == middle for m in matches):
        # At least one actual pair of ASR prefixes, never a majority vote.
        if (len(matches) < 2 or not all(k and k[0] in ('short', 'dip') for k in kinds)
                or not any(k[0] == 'dip' for k in kinds)
                or any(blended_vowel(clip, len(base), 0) < 0 for clip in clips)):
            return None
        for clip, k in zip(clips, kinds):
            if k[0] == 'dip' and not _held_digit(clip, k, base+item.proposed[:2], decode):
                return None
        return LabelRepair(''.join(_replace_label(m, item.proposed) for m in matches),
                           item.proposed, query, item)
    # A sequence with different spellings is not a numeric correction.
    # In that case only restore a locally verified, missing letter.
    parts = []
    for m, clip, k in zip(matches, clips, kinds):
        if (_code(m[2]) == middle or not k
                or (len(matches) > 1 and k[0] != 'letter')):
            parts.append(m[0])
            continue
        restored = _restore_pair(clip, k, base, _code(m[2]), decode)
        if restored == query:
            parts.append(_replace_label(m, middle))
        elif restored == base+item.proposed and len(matches) == 1:
            return LabelRepair(_replace_label(m, item.proposed), item.proposed, query, item)
        else:
            parts.append(m[0])
    fixed = ''.join(parts)
    if fixed != ''.join(m[0] for m in matches):
        return LabelRepair(fixed, middle)
    return None


def _replace_label(m, code):
    return m[0][:m.start(2)-m.start()]+code+m[0][m.end(2)-m.start():]


def repairable(text):
    if '数字' in text and len(text) <= 42:
        m = _MARKED.fullmatch(text)
        if m and suspect(m[1]+m[3].upper()+'E'+m[4].upper()):
            return (m,)
        return ()
    labels = _labels(text)
    if labels and (len(labels) > 1 or len(_code(labels[0][2])) == 2):
        raw = _code(labels[0][2])
        if suspect(labels[0][1]+raw[0]+'E'+raw[-1]):
            return labels
    return ()


def screen(item, text, pcm):
    """Cheap local test before search. A negative result vetoes both."""
    left = len(_compact(text[:item.start]))
    right = len(_compact(text[item.start+len(item.raw):]))
    if BLEND.fullmatch(item.original):
        from codeaudio import blended_vowel
        status = blended_vowel(pcm, left, right)
        if status < 0 or right:
            return status
        row = _ending(text, pcm)
        if row and row[0] in ('letter', 'separate'):
            return -1
        if row and row[0] == 'short':
            return 1
        return status
    if re.fullmatch(r'[A-Z]E\d{0,4}', item.original):
        from codeaudio import separate_letter
        if separate_letter(pcm, left+1, left+len(item.original)+right):
            return -1
    return 0


def acoustic(item, text, pcm, decode, *, screened=None):
    """2 = two complete reads, 1 = local cue needing strong web votes, 0 = abstain."""
    left = _compact(text[:item.start])
    right = _compact(text[item.start+len(item.raw):])
    support = screen(item, text, pcm) if screened is None else screened
    if support:
        return int(support > 0)
    if item.original.isalpha() and not item.proposed[-1].isdigit():
        if GLIDE.fullmatch(item.original):
            from codeaudio import glide_views
            reads = glide_views(pcm, len(left)) if not right else ()
            if len(reads) != 2:
                return 0
            stem = left+item.original[0]
            for raw in reads:
                heard = _compact(decode(raw))
                if not heard.startswith(stem):
                    return 0
                rest = heard[len(stem):]
                if rest[:1] not in ('1', '幺') or rest[1:] not in ('', item.original[-1]):
                    return 0
            return 1
        if not right and BLEND.fullmatch(item.original):
            row = _ending(text, pcm)
            if row and row[0] in ('dip', 'held'):
                if _held_digit(pcm, row, left+item.proposed[:2], decode):
                    return 1
                if row[0] == 'dip':
                    return 0
        return _prefix_evidence(item,left,right,pcm,decode)
    if re.fullmatch(r'[A-Z]{1,3}E[A-Z]{1,2}\d{1,2}', item.original):
        from codeaudio import revision_views
        reads = revision_views(pcm, len(left)+len(item.original)+len(right))
    else:
        from audio18 import views
        _, *reads = views(pcm)
    for view in reads:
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
                   r'|测试|对比|介绍|了解|查看|一下|我|在|是|用|参数|规格|版本|售价|价格|性能|——|[ \t　]',re.I)
SPELLING = re.compile(r'字母|大写|小写|缩写|原样|按原文|保留|拼读')
SPELLING_LABEL = re.compile(
    SPELLING.pattern+'|'+BRAND.pattern+'|'+TOPIC.pattern+'|'+_choices(SERIES)+
    r'|英文|请|这|[一二三四五六七八九]个|的|是|不要查询|不要联网|别查|不联网|[，,：: \t　]')


def _spelling_label(text):
    """Bare initials or one explicit spelling request. No free-form clauses."""
    body = text.removesuffix('。')
    if re.fullmatch(r'[A-Z](?:[.． \t　]?[A-Z]){1,5}', body):
        return True
    if not SPELLING.search(body):
        return False
    matches = list(TOKEN.finditer(body))
    if len(matches) != 1:
        return False
    m = matches[0]
    return not SPELLING_LABEL.sub('', body[:m.start()]) and not SPELLING_LABEL.sub('', body[m.end():])


def label(text):
    if len(text)>42:
        return False
    # An unresolved, standalone digit marker is itself a complete label.
    # Preserve it after the normal fidelity checks. A layout generation
    # can neither settle the ambiguous vowel nor improve a single line.
    if '数字' in text and _MARKED.fullmatch(text):
        return True
    # Keep the spelling and number of individually checked labels.
    if _labels(text, printed=True):
        return True
    if text.endswith(('.', '．')):
        text = text[:-1]
    if _spelling_label(text):
        return True
    spans = list(_spans(text, local=True))
    if not spans:
        # Canonical network labels may contain a hyphen, which TOKEN excludes.
        names = list(chipnames.IDENTITY.finditer(text.removesuffix('。')))
        if len(names) == 1 and '-' in names[0][0]:
            spans = [(names[0], names[0][0].replace('-', ''), '', '')]
    if len(spans)!=1:
        return False
    m,code,_,_ = spans[0]
    if not (SHAPE.fullmatch(code) or (code.isalpha() and len(code)<=3 and m[0].isupper())):
        return False
    left,right = text[:m.start()],text[m.end():].removesuffix('。')
    return not LABEL.sub('',left) and not LABEL.sub('',right)


# A whole short label may still have uncertain letters after local
# replay. Only use this looser check for spacing. It must never create
# a query, change the family name, or turn a letter into a digit.
INITIAL_LABEL = re.compile(
    r'([一-鿿]{2})(?:的|，|,)?[ \t　]{0,3}'
    r'([A-Za-z](?:[ \t　]{0,3}[A-Za-z]){1,2})[。.]?')


def literal_label(text, lexicon):
    if not lexicon or len(text) > 30:
        return False
    if roman_label(text, lexicon):
        return True
    m = INITIAL_LABEL.fullmatch(text)
    if not m or not (m[2].isupper() or (m[2].islower() and m[2].isalpha())):
        return False
    if m[1] in SERIES or m[1] in BRANDS:
        return True
    code = _code(m[2])
    same = getattr(lexicon, 'same_sound', None)
    return bool(same and m[2].isupper() and (BLEND.fullmatch(code) or GLIDE.fullmatch(code))
                and any(all(same(x, y) for x, y in zip(m[1], name)) for name in SERIES))


def vote(item, query, rows, *, categories=False):
    """Only count distinct, strictly delimited product names. Fail closed."""
    if not isinstance(rows,(tuple,list)) or not rows:
        return None
    names = set()
    contexts = set()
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
        # A suggestion mentioning a specific category can support both
        # that category and its generic name. Retain only local allowlist
        # entries, never suggestion text or an inferred product name.
        contexts.update(t for t in TOPICS if t in after[:10] or query.endswith(t))
    if not valid:
        return None
    return len(names), (frozenset(contexts) if categories else item.topic in contexts)


def for_topic(votes, topic):
    """Re-evaluate the same public votes against this utterance's category."""
    return consensus([(count, topic in contexts) for count, contexts in votes])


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
