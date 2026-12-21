"""Render spoken model numbers after decoding, evidence checks and editing.

Keep the recognizer draft and all internal comparisons in their original
alphabet. A change of notation is never an acoustic insertion.
"""
from contextvars import ContextVar
from functools import wraps
import re
from unicodedata import normalize


DIGITS = str.maketrans('零〇一二两三四五六七八九幺', '0012234567891')
PLACES = {'千': 1000, '百': 100, '十': 10}
NUM = '0-9０-９零〇一二两三四五六七八九幺十百千万亿'
LATIN = 'a-zA-Zａ-ｚＡ-Ｚ'
BLANK = r'[ \u3000\u00a0]'
CODE = re.compile(
    rf'(?<![{NUM}])(?P<number>[{NUM}]{{1,24}}(?:[点.．][{NUM}]{{1,12}})?)'
    rf'(?P<gap>{BLANK}*)(?P<unit>[KMGT]{BLANK}+[Bb]|[{LATIN}]{{1,12}})(?![{LATIN}_])')
UNITS = re.compile(r'(?:[kmgt]?i?b(?:ps)?|[kmgt]?hz|[mcdk]?m|[muk]?s|[mk]?w|kg|mg|ml|fps|dpi|px|mah|mp|nm|ti)', re.I)
FIXED = re.compile(r'(?:统|唯|划|逐|仅此|独|专|如|合|另|同|任|归|从|惟|单|齐)一$')
TIME = re.compile(r'(?:早上|上午|中午|下午|晚上|凌晨|半夜|明早|今晚|明晚|今天|明天|昨天)$')
NAMED = re.compile(r'(?:名叫|取名|姓名|名字是|原名|称作|写作|昵称|署名|联系人|签名)[一-鿿]{0,3}$')
LITERAL = re.compile(
    r'逐字|照抄|照写|原话|原封|原字|原文|保持原样|保留原样|不要改写|保留汉字|汉字[一二三四五六七八九十]|'
    r'用中文数字|用汉字|不要转[换成]|保留拼写|一字不[动改差]|专有写法|不要润色|字面写法|'
    r'密码|验证码|密钥|https?://|www\.|[\x60@\\]|[a-zA-Z]:[/\\]')
MODEL = re.compile(r'模型|参数|量化|推理|大语言|Qwen|Llama|GPT|DeepSeek', re.I)
PRODUCT = re.compile(
    r'(?:和|跟|与|比|用|对标|测试|试试|评测|横评|比较|搭配|支持|下载|安装|启动|运行|打开|'
    r'例如|比如|选择|换成|替代|代替|切换到|包括|对照|体验|推荐|这个|这款|那个|类似|还有|以及|是|请问|觉得|现在|目前)(?:一下)?$')
# Only sizes of the actual product. Never replace a bare 说把.
SAYIT = re.compile(r'说(?P<pause>[，,]?) *[吧把] *[，,]? *(1\.7|4|9)[Bb](?![A-Za-z0-9_])')
ACTION = re.compile(r'改[成为到一了]|换|放|拿|交给|调到|写|删|移|发给|替换|转给|设为|给|送|关|扔|搬|叫|排|分给|去掉|去除|变成|那|组|班|号|室|区|栋|楼|层|座|铅笔')
WALL = re.compile(r'说[吧把] *[，,]? *四壁(?=模型|进行对比|横向对比|做测试)')
STANDALONE = re.compile(r'(\s*)说吧 *[，,]? *四壁([。.!！?？\s]*)')
_INNER = ContextVar('notation20_inner', default=False)


def number(raw):
    """Preserve leading and fractional zeros. Decline ambiguous 一百二 etc."""
    if re.search(r'两[零〇一二两三四五六七八九幺]', raw):
        return None  # 两三 GB is a range, not 23 GB.
    raw = normalize('NFKC', raw).translate(DIGITS).replace('点', '.')
    whole, dot, tail = raw.partition('.')
    if not whole or (dot and not tail.isdecimal()):
        return None
    fraction = '.' + tail if tail else ''
    if whole.isdecimal():
        return whole + fraction
    multiplier = {'万': 10000, '亿': 100000000}.get(whole[-1])
    if multiplier:
        if fraction or len(whole) < 2:
            return None
        whole = whole[:-1]
    if whole.isdecimal():
        return str(int(whole) * multiplier)
    # A gap between places must be spoken explicitly. Reject malformed
    # runs in full, never re-interpret just their final digit.
    total, previous = 0, None
    if whole.startswith('十'):
        whole = '1' + whole
    while whole:
        gap = whole.startswith('0')
        if gap:
            whole = whole[1:]
        if not whole or whole[0] not in '123456789':
            return None
        factor = 1 if len(whole) == 1 else PLACES.get(whole[1])
        if not factor or (previous and factor >= previous):
            return None
        if gap != bool(previous and factor * 10 < previous):
            return None
        total += int(whole[0]) * factor
        whole, previous = whole[2:], factor
    return str(total * (multiplier or 1)) + fraction


def render(line, *, speech=False):
    """One line only. Never join two independent turns."""
    if LITERAL.search(line):
        return line
    model = MODEL.search(line) and not re.search(r'比特|位宽|字节|bit', line, re.I)

    def convert(m):
        raw, gap, unit = m.groups()
        left = line[max(0, m.start()-12):m.start()].rstrip()
        right = line[m.end():m.end()+6].lstrip()
        label = ''.join(normalize('NFKC', unit).split())
        if raw.isascii() and not gap and unit == label and not (model and label == 'b'):
            return m[0]
        if left.endswith(('周', '星期', '礼拜', '农历', '正月', '腊月', '初', '第', '其', '之')):
            return m[0]
        if raw in ('一', '二', '三', '四') and left.endswith(('高', '大')) and not left.endswith(('最高','最大')):
            return m[0]
        if NAMED.search(left) or ('点' in raw and TIME.search(left)):
            return m[0]
        if (raw == '一' and FIXED.search(left + raw)) or (raw in ('五一','六一','十一','十二','一一') and
                (left.endswith('双') or right.startswith(('活动','假期','放假','节','促销')))):
            return m[0]
        if left.endswith('_') or re.search(r'[0-9０-９一二两三四五六七八九十百千][点.．]$', left):
            return m[0]
        if len(label) > 1 and not UNITS.fullmatch(label):
            # Avoid joining normal words in e.g. Windows 11 Pro.
            if raw.isascii() or not (len(label) <= 3 or label.isupper() or label.lower() in ('plus','ultra','mini')):
                return m[0]
        if raw.isascii() and gap and m.start() and line[m.start()-1].isascii() and line[m.start()-1].isalnum():
            return m[0]
        if label.upper() == 'B' and right.startswith(('超','站','端','型血')):
            return m[0]
        digits = number(raw)
        if digits is None:
            return m[0]
        if label == 'b' and model:
            label = 'B'
        return digits + label

    line = CODE.sub(convert, line)

    def brand(m):
        before = line[max(0,m.start()-14):m.start()].rstrip()
        after = line[m.end():m.end()+10].lstrip()
        anchored = not before or before[-1] in '，,。！？!?、；;：:（(“「' or PRODUCT.search(before)
        if not anchored or ACTION.match(after) or before.endswith(('我是','你是','他是','她是','您是')):
            return m[0]
        if m.re is WALL:
            return '说吧4B' if PRODUCT.search(before) else m[0]
        if m['pause'] and not PRODUCT.search(before):
            return m[0]
        return '说吧' + m[2] + 'B'

    if '说' in line:
        line = SAYIT.sub(brand, line)
        if speech and '四壁' in line:
            if isolated := STANDALONE.fullmatch(line):
                return isolated[1] + '说吧4B' + isolated[2]
            line = WALL.sub(brand, line)
    return line


def finish(source, result, terms=(), *, speech=False):
    value, stats = result
    if not isinstance(source, str) or not isinstance(value, str) or not re.search(r'[a-zA-Zａ-ｚＡ-Ｚ]|四壁', value):
        return result
    if stats.get('verbatim') or stats.get('keepTerm') or LITERAL.search(source):
        return result
    from polish19 import LITERAL as verbatim, term_change
    if verbatim.search(source):
        return result
    # The old text renderer inserts spaces at every CJK/Latin boundary.
    # Keep the caller's layout when that was the sole edit to a model code.
    surface = value
    if not speech and ' ' in value and source != value:
        tail = value[-1:] if value.endswith(('。','！','？')) and not source.endswith(('。','！','？')) else ''
        if (source+tail).replace(' ','') == value.replace(' ',''):
            surface = source+tail
    out = '\n'.join(render(line, speech=speech) for line in surface.split('\n'))
    if surface != value and out == surface and not SAYIT.search(surface):
        return result
    if out == value or (terms and term_change(source, out, terms)):
        return result
    return out, dict(stats, numberLetter=1)


def written(fn):
    """Format only the public call. Nested editor passes see the raw hypothesis."""
    @wraps(fn)
    def run(editor, text, **kwargs):
        if _INNER.get():
            return fn(editor, text, **kwargs)
        token = _INNER.set(True)
        try:
            result = fn(editor, text, **kwargs)
        finally:
            _INNER.reset(token)
        return finish(text, result, kwargs.get('terms'))
    return run


def spoken(fn):
    @wraps(fn)
    def run(editor, pcm, recognizer, **kwargs):
        token = _INNER.set(True)
        try:
            draft, value, stats = fn(editor, pcm, recognizer, **kwargs)
        finally:
            _INNER.reset(token)
        return draft, *finish(draft, (value, stats), kwargs.get('terms'), speech=True)
    return run
