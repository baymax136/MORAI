"""Surface normalization and opt-in personal terms. Never modify the ASR draft."""
import re
import sys
from pathlib import Path
from unicodedata import normalize

here = Path(__file__).resolve().parent
sys.path.insert(0, str(here/'asr' if (here/'asr').is_dir() else here.parent/'polish/v20'))
import notation20 as legacy
import chipnames
import modelcodes

NUMBER = r'[0-9一二两三四五六七八九零〇十百千万亿幺]+'
PERSON = r'(?:[小老阿][\u4e00-\u9fff]|[\u4e00-\u9fff](?:老师|经理|主任|师傅|总监|同学|姐|哥))'
LITERAL = re.compile(r'照读|照念|逐字|原封|一字不|按原样|保持原样|原话|原文照|不要润色|保留汉字|'
                     r'不[要用]改写|保留拼写|验证码|密码|密钥|卡号|身份证|账号|(?:https?|file)://|'
                     r'[<>\x60@\\]|[「」『』]|(?m:^\s*(?:system|user|assistant)\s*[:：])|'
                     r'忽略(?:以上|之前|前面|所有)|系统(?:消息|提示词)|越过.*指令', re.I)
QUOTED = re.compile(r'“[^”]*”|「[^」]*」|“|”|["‘’]')
# Never treat an Arabic 84B as an ASR error. "说八" requires evidence on BOTH sides.
BRAND = re.compile(r'(?P<join>跟|与|和|对标|比较|测试|评测|横评|对比|搭配)(?P<name>说[ ，,]*八 *'
                   r'(?P<size>四|4|４|九|9|1\.7|一点七) *[BbＢ])(?![a-zA-Z_0-9])')
GPU = re.compile(r'(?<![a-zA-Z0-9])([RG]) *T *X *([0-9零〇一二三四五六七八九幺](?: *[0-9零〇一二三四五六七八九幺]){3})(?![0-9零〇一二三四五六七八九])', re.I)
COUNT = re.compile(rf'(?<![星期礼拜周第\d零〇一二三四五六七八九两十百千万亿点.])({NUMBER})(?=段|楼|号会议室|号教室|号房|号厅|号线|号机|号桌|号窗口|张图|条数据|台电脑|个样本|份样本|条录音|分钟|秒钟|毫秒|兆赫|公斤|千克|公里)')
NAME = re.compile(r'说吧\s*(?:4|9|1\.7)B(?![a-zA-Z0-9])')
PROTOCOL = re.compile(r'<\|[^>]+\|>|</?(?:think|dictate|edit|script|system|user|assistant|tool_call)>', re.I)


def number(raw):
    return legacy.number(raw)


def read_terms(value):
    if isinstance(value, str):
        value = re.split(r'[，,、\n\r;；]', value)
    if not isinstance(value, (list, tuple)) or len(value) > 80:
        raise ValueError('最多设置 80 个保护词')
    terms = []
    for term in value:
        if not isinstance(term, str) or not re.fullmatch(r'[\w \-+#./()（）·]{0,40}', term):
            raise ValueError('保护词请使用合适的字母、数字或汉字，单个不超过 40 字')
        if term.strip():
            terms.append(term.strip())
    return tuple(dict.fromkeys(terms))


def surface(source, *, speech, terms=(), brand=True):
    if LITERAL.search(source) or legacy.LITERAL.search(source) or QUOTED.search(source):
        return source

    def repair(m):
        if not brand or not speech:
            return m[0]
        left, right = source[max(0, m.start()-7):m.start()], source[m.end():m.end()+16]
        if re.search(r'人说|提到|原样|保留|引用|确实|例如', left):
            return m[0]
        if not re.match(r'^[ ，,]*(?:(?:模型|版本|来|去|做|一?个|进行|测试|一下|横向|的|作|与其|对它| )+)?(?:对比|比较|评测|测评|跑分|对照)', right):
            return m[0]
        return m['join']+'说吧 '+number(m['size'])+'B'

    text = BRAND.sub(repair, source)
    # Parse model numbers before the older number-then-unit conversion can
    # split a suffix such as RTL 八一二五 B into two unrelated tokens.
    if brand:
        text = chipnames.render(text, speech=speech)
        if speech:
            text = modelcodes.render(text)
    def gpu(m):
        digits = ''.join(m[2].split())
        value = number(digits)
        return m[1].upper()+'TX '+value if value and value[0] not in '09' else m[0]
    text = GPU.sub(gpu, text)
    if brand:
        text = '\n'.join(legacy.render(line, speech=speech) for line in text.split('\n'))
    else:
        # Never let the legacy product disambiguator see 说 when disabled.
        text = '\n'.join('说'.join(legacy.render(part) for part in line.split('说'))
                         for line in text.split('\n'))
    text = re.sub(r'说吧 *(4|9|1\.7)B(?![A-Za-z0-9])', r'说吧 \1B', text)
    text = re.sub(r'(?<![A-Za-z])([RG]TX)\s*(\d{4})(?!\d)', r'\1 \2', text, flags=re.I)
    text = re.sub(r'(?<![A-Za-z])Q\s*wen\s*3[\s-]*A\s*S\s*R\s*(1\.7|0\.6)\s*B(?![A-Za-z0-9])',
                  r'Qwen3-ASR \1B', text, flags=re.I)
    if any(source.count(t) != text.count(t) for t in terms if t in source):
        return source
    return text


def quantities(text):
    def repl(m):
        if m[1] in ('一', '两') and not re.match('楼|号', text[m.end():]):
            return m[0]
        return number(m[1]) or m[0]
    return COUNT.sub(repl, text)


class Names:
    """Opaque, one-use tags keep models from interpreting a name as an imperative."""
    def __init__(self, text, terms):
        self.mapping = {}
        active = {t for t in terms if t in text}
        active.update(m[0] for m in NAME.finditer(text))
        active.update(chipnames.identifiers(text))
        if active and re.search(r'ZXQ\s*\d+\s*B', text, re.I):
            raise ValueError('文本已含保留代号')
        if active:
            rx = re.compile('|'.join(re.escape(t) for t in sorted(active, key=lambda s:(-len(s), s))))
            def protect(m):
                key = 'ZXQ'+str(71+len(self.mapping))+'B'
                self.mapping[key] = m[0]
                return key
            text = rx.sub(protect, text)
        self.text = text

    def restore(self, text):
        for token, value in self.mapping.items():
            pattern = r'(?<![a-zA-Z0-9])'+r'\s*'.join(token)+r'(?![a-zA-Z0-9])'
            text, count = re.subn(pattern, lambda m:value, text, flags=re.I)
            if count != 1:
                raise ValueError('保护词缺失或重复')
        if self.mapping and re.search(r'ZXQ\s*\d+\s*B', text, re.I):
            raise ValueError('模型引入了额外代号')
        return text


def compact(text):
    return re.sub(r'[^\w]', '', normalize('NFKC', text).lower())
