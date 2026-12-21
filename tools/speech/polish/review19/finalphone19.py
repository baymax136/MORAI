"""Check an uncovered syllable against an intact phrase in this utterance.

The phone sequence only selects a time interval. Characters must come from
an unprompted decode of that waveform. In particular, a name in the history
or glossary is never itself a source of letters.
"""
from dataclasses import dataclass
import re
import numpy as np
from audio18 import clean, review as reread, signature, CRITICAL, NOISE
from bridge19 import risk
from hearagain19 import HAN, NORMAL, PASSES, STAKES, SKIP, warp
from junctionproof19 import INTENT, QUALIFIER
from listen19 import moment
from relisten19 import mute


@dataclass(frozen=True)
class Position:
    index: int
    start: int
    end: int
    phones: tuple
    terminal: bool


RISK = re.compile(r'删除|不能|并非|不是|没有|禁止|取消|请勿|延期|名叫|姓氏|叫做|安排|下一条|无关|前面说|例子|'
                  r'现改|更改|录音中|设为|处方|添加|纠正|重写|是指|改口|用药|翻译|用法|输入|读音|误听|'
                  r'原话|补字|改错|朗读|重复|帮我|发给|价格调整|密码|敏感|填空|不要|别动|保留|标点')
INELIGIBLE = re.compile(r'[一两二三四五六七八九十零〇百千万亿点个的了也啊嘛呢哦嗯哈呃吧哎嘿其吗哪住否没不未别无勿然它她他我你您们谁每或则只要有今昨前后天月年就会应得可再才最仅先还等是能尚约]')


def locations(track, text, pcm):
    x = clean(text)
    if (not 9 <= len(x) <= 79 or not HAN.fullmatch(x) or not NORMAL.fullmatch(text)
            or not 1100 <= len(pcm)//32 <= 14800 or NOISE.search(text)
            or any(p.search(x) for p in (INTENT, STAKES, RISK))):
        return
    side = getattr(track, 'simultaneous', None)
    if side is None:
        return
    units, _, path = track.hypotheses(text)
    ev = track.events
    if len(units) != len(x) or len(path) < .88*len(x) or len(path) < 4:
        return
    for (prev, left), (at, right) in zip(path, [*path[1:], (len(x), len(ev))]):
        if at != prev+1 or at < 4 or not 2 <= right-left <= 4:
            continue
        tail = at == len(x)
        if tail:
            # Require recurrence of a complete two-character left anchor in
            # a different clause. A single isolated name is never completed.
            if (x[:-3].count(x[-2:]) != 1 or not re.search('[。！？?!]', text[:-3])
                    or re.search(r'[零两一二三四五六七八九十百千万亿]', x[-6:])):
                continue
        elif (right != left+2 or len(x)-at < 3 or x[at] != '的'
              or not re.search(r'(?:在|从|到)[一-鿿]{2,5}$', x[:at])
              or units[at].start != units[prev].end):
            continue
        peak = ev[left+1:right]
        if (min(v.probability for v in peak) < .92 or ev[left].probability < .84
                or (not tail and ev[right].probability < .84)):
            continue
        lo = (moment(ev[left])//16 + moment(peak[0])//16)//2
        hi = len(pcm)//32 if tail else (moment(peak[-1])//16 + moment(ev[right])//16)//2
        region = side[max(0, peak[0].frame-2):peak[-1].frame+3, :2]
        if (not 87*len(peak) <= hi-lo <= 330*len(peak) or not region.size
                or not np.isfinite(region).all() or region.max() > .10):
            continue
        yield Position(at, lo, hi, tuple(v.phone for v in peak), tail)


def proposal(track, text, site, peers):
    p, n = site.index, len(site.phones)
    x = clean(text)
    options = set()
    for other in peers:
        y = clean(other)
        if not site.terminal and (len(y) != len(x)+n or y[:p]+y[p+n:] != x):
            continue
        if site.terminal and (len(y) < n+5 or y[-5-n:-n] != x[-5:]):
            continue
        w = y[-n:] if site.terminal else y[p:p+n]
        if (not HAN.fullmatch(w) or tuple(track.alphabet.phones(w)) != site.phones
                or INELIGIBLE.search(w) or any(z.search(other) for z in (INTENT, NOISE, RISK))):
            continue
        if site.terminal:
            if (x[:-3].count(x[-2:]+w) != 1 or w in x[-2:]
                    or x.count(x[-1]+w) != 1 or NOISE.search(x+w)):
                continue
        elif w not in ('上', '里', '中', '内'):
            continue
        options.add(w)
    if len(options) != 1:
        return
    word = options.pop()
    y = x[:p]+word+x[p:]
    if (risk(x, y, p, p, word) or CRITICAL.findall(x) != CRITICAL.findall(y)
            or QUALIFIER.findall(x) != QUALIFIER.findall(y)):
        return
    a, b = track.likelihood(x), track.likelihood(y)
    if a is None or b is None or not np.isfinite(b-a) or b-a < max(5., 3.1*n):
        return
    units = track.alphabet.split(text)
    at = units[p-1].end
    if site.terminal:
        if text[at:] not in ('', '。') or not all(clean(s).endswith(x[-5:]+word) for s in peers):
            return
    if not any(clean(s) == y for s in peers):
        return
    return word, text[:at]+word+text[at:], round(b-a, 3)


def review(rec, text, state, info):
    if (not state or any(info.get(k) for k in SKIP) or info.get('reviewMs')
            or not hasattr(rec, 'mandarin') or state.get('track') is None):
        return
    t, pcm = state['track'], state['pcm']
    sites = list(locations(t, text, pcm))
    if len(sites) != 1:
        return
    packet = state.get('packet') or reread(rec, pcm, initial=text)
    if packet['id'] != signature(pcm) or packet['heard'][0] != text:
        return
    state['packet'] = packet
    site = sites[0]
    result = proposal(t, text, site, packet['heard'][1:])
    if not result:
        return
    word, output, gain = result
    p = site.index
    x = clean(text)
    anchor = x[p-3:p] + word + x[p:p+3]
    a, b = max(0, site.start-1270), min(len(pcm)//32, site.end+1330)

    def read(wave, plan):
        value = rec.mandarin(warp(wave, *plan))
        if not value or NOISE.search(value):
            return None
        return clean(value)

    for plan in PASSES:
        s = read(pcm[a*32:b*32], plan)
        if not s or s.count(anchor) != 1:
            return
    full = [read(pcm, p0) for p0 in PASSES[:4]]
    if sum(bool(s and s.count(anchor) == 1) for s in full) < 3:
        return
    cut = mute(pcm, site.start, site.end)[a*32:b*32]
    for plan in PASSES[:3]:
        s = read(cut, plan)
        if not s or x[p-2:p]+word+x[p:p+2] in s:
            return
    multi = int(len(word) > 1)
    return output, dict(accepted=1, added=len(word), multi=multi, detected=1, review=1,
                        possibleMulti=multi, localVotes=6, muteControls=3, ctcGain=gain,
                        windows=info.get('windows', 0)+13, terminalRepeat=int(site.terminal),
                        boundedParticle=int(not site.terminal),
                        reviewMs=[max(0, site.start-330), min(len(pcm)//32, site.end+330)])
