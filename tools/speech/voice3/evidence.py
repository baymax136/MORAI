"""Targeted re-listening. Keep the visible first pass intact.

Verify a clause boundary or a narrowly scoped homophone in context.
No generated continuation can be inserted as evidence.
"""
from itertools import groupby
import re
import numpy as np
from notation import NUMBER, compact, LITERAL, QUOTED, legacy
from speech import BPS, utter
from audio18 import views
from corrections import ACTION, WHO, resolve
from dictation import boundary_question

PROVISION=re.compile(
    r'(?:自备|自带|携带|带上|带好|带着|准备好|带来)'
    r'[^，。、；\n]{1,18}(?P<cut>、)(?P<object>[^，。；\n]{1,18}?)'
    r'(?P<after>[，,]?)由[^，。；\n]{1,14}(?:提供|准备|发放|配发|统一发)')
BOOKING=re.compile(
    rf'(?P<verb>订|预订|预定|订购)(?:好)?了?\s*{NUMBER}\s*(?P<unit>辆|台|间|桌|份|张|套|箱|个|件|位)'
    rf'[^。\n]{{0,6}}[。；，, ]*(?:我|刚才|刚刚|刚才我)?(?:说错了|说反了|不对|更正一下|口误|报错了)'
    rf'[，。 ]*(?P<ambiguous>指定)(?=了?\s*{NUMBER}\s*(?P=unit))')


# Speech recognition can insert typographic quotes around a spoken model
# size. Never remove a quote around natural-language prose or an Arabic 84B.
MODEL_QUOTE=re.compile(r'“(?:说[吧八])?[零〇一二两三四五六七八九十点0-9. ]{1,9}[Bb]”')
AMBIGUOUS_SIZE=re.compile(r'(?P<join>比较|对比|测试|搭配|评测|使用|把|跟|与|和|用)说八(?P<size>四|4|九|9|一点七|1\.7) *[Bb](?=和|与|以及|这款|这两个|、|模型|版本|还有|对照|比较)')
DOMAIN=re.compile('输入法|语音输入|听写工具|口述整理|润色模型|转写工具')


def model_phrase(text):
    if not DOMAIN.search(text) or not re.search('说[“ ]?八',text):
        return None
    if (LITERAL.search(text) or legacy.LITERAL.search(text) or
            re.search('读作|读成|引号|原字|拼法|人说|他说|追问|原封|音译|照抄|引用|转述|说的是|原本就叫',text)):
        return None
    clean=MODEL_QUOTE.sub(lambda m:m[0][1:-1],text)
    matches=list(AMBIGUOUS_SIZE.finditer(clean))
    if len(matches)!=1 or QUOTED.search(clean):
        return None
    i=matches[0].start('size')-1
    return clean[:i]+'吧'+clean[i+1:]


# A hesitation may get attached to the preceding name as a question
# ("给甲啊？不对，给乙"). Only a real pause *before* that syllable
# and independent decoding of both halves can move the boundary.
HESITATION=re.compile(
    rf'{ACTION}{WHO}(?P<cut>[哦噢啊呃嗯])(?P<stop>[？?，,。！!])\s*'
    rf'不对[，,。！!\s]+(?:是)?(?:先|只)?{ACTION}{WHO}(?=[，,。！!；;\s]|$)')


def needs_recheck(text):
    return bool(PROVISION.search(text) or BOOKING.search(text) or model_phrase(text)
                or HESITATION.search(text) or any(boundary_question(line) for line in text.splitlines()))


def corroborate_brand(rec,raw,line,expected):
    """Require both model context and two complete waveform re-decodes.
    Orthographic punctuation alone must never decide the product name.
    """
    agree=0
    for view in list(views(raw))[1:]:
        observed=compact(utter(rec,view))
        if observed==compact(expected):
            agree+=1
        elif observed!=compact(line):
            return False
    if agree!=1:return agree==2
    a=np.frombuffer(raw,dtype='<i2')
    n=int((len(a)-1)/1.05)
    test=np.zeros(2240+n+1600,dtype='<i2')
    test[2240:2240+n]=np.rint(np.interp(np.arange(n)*1.05,np.arange(len(a)),a))
    return compact(utter(rec,test.tobytes()))==compact(expected)


def pauses(raw):
    # Approximate phrase timings only nominate a cut. Independent decoding
    # of both sides must then agree with every spoken character.
    samples=np.frombuffer(raw,dtype='<i2')
    levels=samples[:len(samples)//160*160].reshape(-1,160).astype(np.float32).std(axis=1)
    quiet=levels<max(22.,float(np.percentile(levels,90))*.04)
    start=0
    for idle,group in groupby(quiet):
        size=sum(1 for _ in group)
        mid=(start+size/2)/100
        if idle and size>=14 and .40<mid<len(raw)/BPS-.40:
            yield int(mid*16000)*2
        start+=size


def split_phrase(rec,raw,line,m,*,hesitation=False):
    pos=m.start('cut')
    left,right=compact(line[:pos]),compact(line[pos if hesitation else pos+1:])
    if not left or not right:
        return None
    if hesitation:
        revised=line[:pos]+'，'+m['cut']+'，'+line[m.end('stop'):]
        plan=resolve(revised,())
        if not plan or plan.conflict or 'recipient' not in plan.kinds:
            return None
    target=len(left)*len(raw)/(len(left)+len(right))
    choices=sorted(pauses(raw),key=lambda x:abs(x-target))
    for cut in choices[:2]:
        if abs(cut-target)>max(.90*BPS,.12*len(raw)):
            continue
        a=utter(rec,raw[:cut])
        if compact(a)!=left:
            continue
        b=utter(rec,raw[cut:])
        if compact(b)!=right:
            continue
        if hesitation:
            if not re.search('[?？]',a+b):
                return revised
            continue
        return line[:pos]+'。'+m['object']+line[m.end('after'):]
    return None


def booking(rec,raw,line,m):
    verb='定' if m['verb']=='预定' else '订'
    expected=line[:m.start('ambiguous')]+'只'+verb+line[m.end('ambiguous'):]
    if not all(compact(utter(rec,x))==compact(expected) for x in list(views(raw))[1:]):
        return None
    return expected


def verification_audio(raw):
    """Limit surplus *leading* quiet in one cross-sentence decoding view.

    The mic gate, a file and a browser can put different amounts of silence
    before the identical phrase. Keep 240 ms for quiet consonants. Do not
    alter the saved waveform, its time coordinates or the original ASR pass.
    """
    samples = np.frombuffer(raw, dtype='<i2').astype(np.int32)
    active = np.flatnonzero(np.abs(samples) > 150)
    if not active.size:
        return raw
    return raw[max(0, int(active[0])*2 - 240*32):]


def corroborate_boundary(turn, lines, i, m):
    """A VAD split can turn an assertion into a question. A missing
    question mark in just one decode is insufficient corroboration."""
    if i+1 >= len(lines):
        return None
    lo, hi = turn.spans[i]
    following, end = turn.spans[i+1]
    if not (0 <= lo < hi <= following < end <= len(turn.buf) and end-lo <= 24*BPS):
        return None
    line = lines[i]
    raw = bytes(turn.buf[lo:end])
    text = line+lines[i+1]
    if not compact(lines[i+1]) or re.search('[?？]', line[:m.end()]+lines[i+1]):
        return None
    # Different clients wait different times for automatic stop. Normalize
    # only quiet padding in the two corroboration views, never the draft,
    # the user's recording, or the audio used for final transcription.
    samples = np.frombuffer(raw, dtype='<i2').astype(np.int32)
    active = np.flatnonzero(np.abs(samples) > 150)
    if active.size and active[-1]*2 > following-lo:
        raw = raw[:(int(active[-1])+1)*2+int(.18*BPS)]
    full = utter(turn.rec, verification_audio(raw))
    if compact(full) != compact(text) or re.search('[?？]', full):
        return None
    prefix = compact(line[:m.start()])
    if not prefix:
        return None
    target = len(prefix)*(hi-lo)/len(compact(line))
    for cut in sorted(pauses(raw[:hi-lo]), key=lambda p: abs(p-target))[:2]:
        if abs(cut-target) > max(BPS, .13*(hi-lo)):
            continue
        suffix = utter(turn.rec, verification_audio(raw[cut:]))
        if compact(suffix) == compact(text[m.start():]) and not re.search('[?？]', suffix):
            return line[:m.end()]+'。'
    return None


def verify(turn,source,terms,brand=True):
    lines=list(turn.parts)
    if not needs_recheck(source) or len(turn.spans)!=len(lines):
        return source,'',False
    messages=[]
    probes=0
    for i,line in enumerate(lines):
        p=PROVISION.search(line)
        b=BOOKING.search(line)
        name=model_phrase(line) if brand else None
        h=HESITATION.search(line)
        q=boundary_question(line)
        if not p and not b and not name and not h and not q:continue
        probes+=1
        if probes>2 or sum(map(bool,(p,b,name,h,q)))>1 or (h and HESITATION.search(line,h.end())):
            return source,'多处语义不确定，请回听原声',True
        lo,hi=turn.spans[i]
        raw=bytes(turn.buf[lo:hi])
        try:
            if q:
                revised=corroborate_boundary(turn,lines,i,q)
            elif name:
                revised=name if corroborate_brand(turn.rec,raw,line,name) else None
            elif h:
                revised=split_phrase(turn.rec,raw,line,h,hesitation=True)
            else:
                revised=split_phrase(turn.rec,raw,line,p) if p else booking(turn.rec,raw,line,b)
        except (OSError,RuntimeError,ValueError):
            revised=None
        if name and not revised:
            return source,'相近的产品名和型号需回听确认',True
        if not revised or any(line.count(t)!=revised.count(t) for t in terms):
            if name:return source,'保留保护词中的产品名',True
            if q:return source,'分工改口可能是问句，请回听原声',True
            if h:return source,'接收人改口与疑问尚未区分，请回听原声',True
            return source,'自备和提供的范围需回听确认' if p else '预订和指定同音，请回听确认',True
        lines[i]=revised
        if q:
            messages.append('两次跨句复听核对了分工和疑问语气')
        elif name:
            messages.append('结合输入法语境和两次复听核对了产品名与型号')
        elif h:
            messages.append('按原声停顿和前后复听核实了接收人的改口')
        else:
            messages.append('按原声停顿复核了自备与提供的范围' if p else '按两次原声复听校正了预订的同音词')
    return '\n'.join(lines),'。'.join(messages),False
