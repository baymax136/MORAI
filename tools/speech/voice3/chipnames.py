"""Model names in Chinese dictation. Match a product family AND a code.

Catalogue membership is evidence for a spelling, never a licence to guess a
different letter or generation. No general phonetic replacement of Chinese.
"""
import re
from unicodedata import normalize

# Xiaomi's product specifications and 2026 Q3 results use 玄戒O1 / O3 / O100 /
# D100. A future or hypothetical number can still be transcribed literally.
XRING = frozenset(('O1', 'O3', 'O100', 'D100', 'T1'))
SURGE = frozenset(('T1', 'T1S', 'P1', 'P2', 'G1', 'C1'))
SPACE = r'[ \t\u3000\u00a0]{0,3}'
DIGIT = '0-9０-９零〇一二三四五六七八九幺十百千'
NUM = rf'[{DIGIT}](?:{SPACE}[{DIGIT}]){{0,6}}'
END = rf'(?![a-zA-ZＡ-Ｚａ-ｚ_{DIGIT}万亿]|[.．点][{DIGIT}])'
# No match spanning a pause, an unrelated sentence, or a model-like phrase
# that is being quoted or discussed as a spelling rather than a product.
AS_WRITTEN = re.compile(
    r'玄幻|小说|修炼|修仙|境界|法术|台阶|关卡|角色名|游戏名|笔名|网名|人名|昵称|姓氏|地名|店名|书名|群名|'
    r'故意|别纠正|不要纠正|别改|不要改|保留原|按原|原样|照写|抄写|谐音|同音|音译|拼音|念作|读作|写作|'
    r'字面|汉字|中文数字|错别字|说成|听成|识别成|写成|写的是|那个字|拼写|序列号|订单号|编号是|'
    r'绝密|机密|原封|逐字|照抄|照读|保留字|游戏等级|名称就叫|网游|虚构|自创|'
    r'排放标准|排放法规|《|》|[‘’“”「」『』"\x60@\\]|://')
CHIP = re.compile(r'小米|红米|芯片|处理器|自研|芯片组|手机|平板|手表|基带|骁龙|天玑|麒麟|SoC|XRING|Xiaomi', re.I)
NETWORK = re.compile(r'英特尔|瑞昱|博通|高通|联发科|芯片|网卡|网口|网线|网速|网关|路由|交换机|有线|无线|以太网|网桥|驱动|Intel|Realtek|Broadcom|Wi-?Fi|[25]\.5[Gg]', re.I)
AFTER = re.compile(r'^[ \t]*(?:[年月日时点分秒个层天张台次条本只片页组万亿]|号(?:楼|线|房|桌|会议室)|纳米|毫秒|块钱|万元|公里|公斤|级台阶)')
ALIAS = rf'(?:玄{SPACE}[戒阶界介诫届]|[旋悬宣]{SPACE}[戒阶界])'
# Keep explicit zero distinct from the letter O. 欧 is considered only when
# immediately attached to a matching family, never for bare 欧三 or 哦，三.
FAMILY = re.compile(
    rf'(?P<family>{ALIAS}|澎{SPACE}湃|(?<![a-zA-Z0-9_])XRING){SPACE}'
    rf'(?P<prefix>[ODTPGCＯＤＴＰＧＣ欧]){SPACE}(?P<digits>{NUM})(?:{SPACE}(?P<suffix>[SＳ]))?{END}', re.I)
# Additional models in a comparison inherit a family only through a local list
# connector. They keep their own letters, digits and position in the utterance.
NEXT = re.compile(
    rf'(?P<join>{SPACE}(?:、|和|跟|与|及|以及|还是|对比|相比|[，,]而不是|[，,]不是|[，,]是|/){SPACE})'
    rf'(?P<prefix>[ODTＯＤＴ]){SPACE}(?P<digits>{NUM}){END}', re.I)
NIC = re.compile(
    rf'(?<![a-zA-Z0-9_])(?P<prefix>R{SPACE}T{SPACE}L|B{SPACE}C{SPACE}M|I{SPACE}P{SPACE}Q|'
    rf'Q{SPACE}C{SPACE}A|M{SPACE}T|I){SPACE}(?P<digits>{NUM})'
    rf'(?:{SPACE}(?P<dash>[-－]?){SPACE}(?P<suffix>[a-zA-Z]{{1,3}}))?{END}', re.I)
# Strict, canonical forms used for one-to-one checks after the editor. Never
# use an unordered set here: O1 and O3 can exchange places without changing it.
IDENTITY = re.compile(
    r'(?:玄戒[ODT]\d{1,4}|澎湃[TPGC]\d{1,4}S?|(?<![\w.])XRING [ODT]\d{1,4}|'
    r'(?:RTL|BCM|IPQ|QCA|MT)\d{4,6}[A-Z]{0,3}|I22[56]-(?:V|LM|IT))(?![a-zA-Z0-9_])')
JOINED = re.compile(r'(玄戒|澎湃)[ \t]+(?=[ODTPGC]\d{1,4}S?(?![a-zA-Z0-9_]))')


def identifiers(text):
    return tuple(m[0] for m in IDENTITY.finditer(text))


def _ascii(raw):
    return ''.join(normalize('NFKC', raw).split()).upper()


def _number(raw):
    # The same parser handles leading zeros and spoken place values for RTX
    # and quantities. Ambiguous readings remain untouched.
    from notation20 import number
    value = number(_ascii(raw))
    return value if value and value.isdecimal() else ''


def _local(text, match):
    left = re.split('[。！？!?；;\n]', text[max(0, match.start()-32):match.start()])[-1]
    right = re.split('[。！？!?；;\n]', text[match.end():match.end()+28])[0]
    return left + ' ' + right


def _skip(text, match):
    return (AFTER.match(text[match.end():match.end()+8]) or
            AS_WRITTEN.search(text[max(0, match.start()-28):match.end()+24]))


def quoted_code(text):
    """An ASR-added pair of quotes around a known model, never quoted prose."""
    m=re.search('“([^“”]{3,22})”',text)
    if not m or text.count('“')!=1 or text.count('”')!=1:
        return text
    span=m[1]
    family=FAMILY.fullmatch(span)
    outside=text[:m.start()]+' '+text[m.end():]
    if (not family or family['family'] not in ('玄戒','澎湃') or not CHIP.search(outside)
            or AS_WRITTEN.search(outside) or re.search(r'引号|引用|专门|逐字|照念|照录|写法|原文|照着',outside)):
        return text
    code=_ascii(family['prefix'])+_number(family['digits'])+_ascii(family['suffix'] or '')
    if code not in (XRING if family['family']=='玄戒' else SURGE):
        return text
    return text[:m.start(1)]+family['family']+code+text[m.end(1):]


def render(text, *, speech):
    """Normalize restricted model spans without sending the utterance anywhere."""
    if not re.search(r'[玄旋悬宣澎RrBbIiQqMmXx]', text):
        return text

    def family(m):
        if _skip(text, m):
            return m[0]
        name = _ascii(m['family'])
        digits = _number(m['digits'])
        if not digits or len(digits)>4:
            return m[0]
        prefix = _ascii(m['prefix'])
        suffix = _ascii(m['suffix'] or '')
        code = ('O' if prefix=='欧' else prefix) + digits + suffix
        nearby = _local(text,m)
        context = CHIP.search(nearby)
        if name=='澎湃':
            if code not in SURGE or prefix=='欧':
                return m[0]
            return name+code
        if suffix or prefix not in ('O','D','T','欧'):
            return m[0]
        if prefix=='欧' and (not speech or code not in XRING):
            return m[0]
        if name=='XRING':
            return 'XRING '+code
        if name!='玄戒':
            if not speech:
                return m[0]
            alone = not text[:m.start()].strip() and not text[m.end():].strip('。！？，,.!? \t\n')
            paired = any(_ascii(other['family'])==name and
                         _ascii(other['prefix'])+_number(other['digits']) in XRING
                         for other in FAMILY.finditer(nearby))
            if not (context or ((alone or paired) and code in XRING)):
                return m[0]
            if code not in XRING and not re.search(r'小米|Xiaomi', nearby, re.I):
                return m[0]
        return '玄戒'+code

    text = FAMILY.sub(family, text)
    # Use a bounded pass over adjacent codes, never across line breaks.
    additions = []
    for anchor in IDENTITY.finditer(text):
        if not anchor[0].startswith(('玄戒','XRING ')):
            continue
        index = anchor.end()
        for _ in range(8):
            m = NEXT.match(text, index)
            if not m or _skip(text, m):
                break
            digits = _number(m['digits'])
            if not (1<=len(digits)<=4):
                break
            additions.append((m.start(), m.end(), m['join']+_ascii(m['prefix'])+digits))
            index = m.end()
    if additions:
        parts, offset = [], 0
        for lo,hi,new in additions:
            parts.extend((text[offset:lo],new))
            offset=hi
        text=''.join(parts)+text[offset:]

    def network(m):
        if _skip(text,m) or not NETWORK.search(_local(text,m)):
            return m[0]
        prefix = _ascii(m['prefix'])
        digits = _number(m['digits'])
        suffix = _ascii(m['suffix'] or '')
        if prefix=='I':
            if digits not in ('225','226') or suffix not in ('V','LM','IT'):
                return m[0]
            return 'I'+digits+'-'+suffix
        if not 4<=len(digits)<=(6 if prefix=='BCM' else 4):
            return m[0]
        return prefix+digits+('-' if m['dash'] else '')+suffix

    return NIC.sub(network, text)
