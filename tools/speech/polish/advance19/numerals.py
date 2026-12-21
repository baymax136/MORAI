"""Diagnostic for Han deletion spans caused by written Arabic numerals.

This does not change any original alignment, reference, normative error
rate or test selection. Only identify a notation match if the number is
unique and adjacent non-numeral context on at least one side agrees.
"""
from collections import Counter
import re
import unicodedata
from field19 import letters
from attributed19 import gaps,copies
from score17 import align,exact_span

DIGITS='零一二三四五六七八九'
NUMERIC=re.compile(r'(?<![\d.,:：/A-Za-z_+\-])(?P<integer>[0-9]{1,4})(?:\.(?P<fraction>[0-9]{1,5}))?(?![0-9A-Za-z_]|[.,:：/][0-9])')


def forms(whole,fraction=None):
    spell=lambda token:''.join(DIGITS[int(j)] for j in token)
    candidates={spell(whole)}
    if whole[0]!='0':
        full=''
        zero=False
        for j,n in enumerate(whole):
            if n=='0':
                zero=True
                continue
            if zero:full+='零'
            full+=DIGITS[int(n)]+' 十百千'[len(whole)-j-1].strip()
            zero=False
        if full.startswith('一十'):full=full[1:]
        candidates.add(full)
    if fraction:
        return {v+sep+spell(fraction)for v in candidates for sep in ('点','点儿')}
    return {v for v in candidates if len(v)>1}


def segments(expected,draft):
    ref=letters(expected)
    original=unicodedata.normalize('NFKC',draft)
    found=set()
    for m in NUMERIC.finditer(original):
        left,right=letters(original[:m.start()]),letters(original[m.end():])
        if not left and not right:continue
        for word in forms(m['integer'],m['fraction']):
            if ref.count(word)!=1:continue
            a=ref.index(word)
            b=a+len(word)
            both=left and right and ref[:a].endswith(left[-1:]) and ref[b:].startswith(right[:1])
            match=(both or len(left)>=2 and ref[:a].endswith(left[-2:]) or
                   len(right)>=2 and ref[b:].startswith(right[:2]))
            if not match:continue
            # A digit inside a longer number is ambiguous. Do not invent
            # a match between a year, currency value, ratio or code.
            before,after=ref[a-1:a],ref[b:b+1]
            if (before and before in DIGITS+'十百千万亿点〇两') or (after and after in DIGITS+'十百千点〇两'):continue
            if word.endswith('儿'):continue
            found.add((a,b))
    return found


def overlaps(zones,a,b):
    return any(max(i,a)<min(j,b) for i,j in zones)


def report(rows):
    c=Counter(rows=len(rows),rowsWithSpans=0,spans=0,notationRows=0,notationSpans=0,
              candidateRows=0,candidateSpans=0)
    for row in rows:
        ref,x=letters(row['expected']),letters(row['input'])
        _,spans=gaps(ref,x)
        if not spans:continue
        zones=segments(row['expected'],row['input'])
        ordinary=[(a,b)for a,b in spans if not overlaps(zones,a,b)]
        count=len(spans)-len(ordinary)
        c.update(rowsWithSpans=1,spans=len(spans),notationRows=int(bool(count)),notationSpans=count,
                 candidateRows=int(bool(ordinary)),candidateSpans=len(ordinary))
        for key,value in row['output'].items():
            seq=letters(value)
            idx=align(ref,seq)[1]
            for a,b in ordinary:
                word=ref[a:b]
                if exact_span(idx,a,b) and copies(seq,word)>copies(x,word):
                    c['added_'+key]+=1
    return c


def verify():
    assert forms('19')=={'一九','十九'}
    assert '一千零五' in forms('1005') and '三百一十' in forms('310')
    assert segments('最后是六点儿七个亿','最后是6.7个亿。')=={(3,7)}
    assert segments('共十八个文件','共18个文件。')=={(1,3)}
    assert segments('今年二零二七年','今年２０２７年。')=={(2,6)}
    assert not segments('共十八个文件','共8个文件。')
    assert not segments('最后是六十七个亿','最后是6.7个亿。')
    assert not segments('最后是六点儿七个亿','最后是67个亿。')
    assert not segments('票价是十八元','车价18万')
    assert not segments('本次十九人','本次19.5人')
    assert not segments('快递十九号','快递A19号')
    assert not segments('十九号和十九号','19号和19号')
    assert not overlaps({(2,5)},5,7)

