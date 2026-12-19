"""Reconcile locally re-decoded audio without relying on a known dropout.

Both decodes may be from the same recognizer. They propose actual strings,
never unconstrained mask completions. Score an isolated edit in the original
context, not the fluency of an entire alternative transcript.
"""
from collections import Counter
from difflib import SequenceMatcher
from math import isfinite
import re

import numpy as np
from cadence import align
from context12 import MODAL, NUMBER
from loss16 import GLYPH, NO_INSERT
from phonetic13 import HAN, clean, evidence, fixed, forbidden
from plan16 import plan as select
from recovery16 import permitted, probabilities
from semantic15 import LITERAL, PROTECTED
from thirteenth import assemble, FAIL


ALLOWED = re.compile(r'[一-鿿a-zA-Z0-9，。、；：？！,.;:?!\s]+')
TITLE = re.compile('先生|女士|老师|同学|主任|医生|教授|律师|总监|经理|师傅|医师|警官|博士|小姐|总裁')
PERSON = re.compile('(?:名叫|叫|姓|先生|女士|同事|联系|交给|转给|递给|小名|名是)$')
PERSONAL = re.compile('(?:小|老|阿)[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦何吕张孔曹许严华金魏陶姜谢邹苏潘范马高林胡黄郭罗梁宋唐徐刘曾彭萧肖程]')
RISK = re.compile('们|妳|仅|必须|务必|禁止|拒绝|不能|莫|并非|别|非得|反对|务须|'
                  '收款|收钱|付款|支付|订购|开通|关闭|关掉|打开|移除|重置|停用|'
                  '注销|购买|删掉|删去|批准|开启|修改|撤回|分期|放弃|接受|执行|'
                  '俩|半|壹|贰|叁|肆|伍|陆|柒|捌|玖|拾|佰|仟|廿|零|负|加倍|翻倍')
NOISE = re.compile('嗯|呃|啊|呀|哦|谢谢|感谢|点赞|订阅|关注|大家好|再见|拜拜|视频|播放|字幕|广告')
OPEN_END = re.compile('的时候$|的话$|因为$|所以$|然后$|如果$|但是$|原来$|就是说$|而且$')
CONDITION = re.compile('除非|否则|只要|如果|才能|才会|才可|以前|以后|之前|之后|仅限|直到|一旦|至少|至多|最多')
STOP = '。？！；，、啊哦呀吧嘛啦呢么吗喔了哈呗哟'
SKIP = ('literal','protected','badTiming','veto','fallback','senseDeferred',
        'proposalFallback','semanticFallback','streamFallback','semanticVeto')


def plan(model, segments, limit=3, audio_ms=14500, *, full=False):
    """Opt in to reviewing a whole short turn even if the locator is quiet."""
    try:
        picks = select(model.index, segments, limit, audio_ms, model.locate)
    except FAIL:
        if model.provider.request == 'cuda':
            raise
        picks = select(model.index, segments, limit, audio_ms)
    if (picks or type(segments) not in (tuple, list) or len(segments) != 1
            or not isinstance(segments[0], dict) or type(limit) != int or limit <= 0):
        return picks
    row = segments[0]
    text = row.get('text')
    start, end = row.get('start'), row.get('end')
    if (any(type(v) not in (int, float) or not isfinite(v) for v in (start, end, audio_ms))
            or start < 0 or not 450 <= end-start <= min(14500, audio_ms)
            or not isinstance(text, str) or not eligible(text)):
        return []
    # An unusually sparse first pass can be a symptom of an early stop.
    # This is only a review priority, never evidence in favor of an edit.
    if full or len(clean(text))*1000 < (end-start)*2.6:
        return [dict(i=0, ms=round(end-start), reason='full' if full else 'sparse')]
    return []


def eligible(text):
    return (len(text) <= 128 and 5 <= len(clean(text)) <= 86
            and ALLOWED.fullmatch(text) and not LITERAL.search(text) and not forbidden(text))


def safe(x, i, j, word):
    old = x[i:j]
    if (not HAN.fullmatch(old+word) or any(fixed(t) or NO_INSERT.search(t) or RISK.search(t)
            or NOISE.search(t) or TITLE.search(t) for t in (old, word))
            or NUMBER.search(x[i-1:i]+x[j:j+1]) or TITLE.match(x[j:]) or PERSON.search(x[:i])):
        return False
    if not word.strip('着过的呢吧啊呀吗啦了么哦嘛'):
        return False
    if len(old) == len(word) and set(old+word) & PROTECTED:
        return False
    y = x[:i] + word + x[j:]
    # Test across the seam as well. A single inserted character can complete
    # an instruction, an honorific, a number or a qualification.
    return permitted(x, y) and all(rx.findall(x) == rx.findall(y)
                                   for rx in (NO_INSERT, MODAL, RISK, TITLE, PERSONAL, NOISE, CONDITION))


def spans(x, heard, loss):
    """Find a bounded change between exact anchors; allow one damaged neighbor."""
    y = clean(heard)
    if (x == y or len(y) > 94 or not ALLOWED.fullmatch(heard) or forbidden(heard)
            or LITERAL.search(heard) or not permitted(x, y)):
        return {}
    match = SequenceMatcher(None, x, y, autojunk=False)
    if match.ratio() < .58:
        return {}
    offsets = [m.start() for m in GLYPH.finditer(heard)]
    ops = match.get_opcodes()
    result = {}
    for k, (tag, i, _, a, _) in enumerate(ops):
        if tag == 'equal' or min(i, a) < 2:
            continue
        # A surviving glyph can split the same omission into two edits.
        end = k+2 if (k+2 < len(ops) and ops[k+1][2]-ops[k+1][1] == 1) else k
        _, _, j, _, b = ops[end]
        extra = (b-a) - (j-i)
        if not 0 <= extra <= 8 or not 1 <= b-a <= 8 or j-i > 3:
            continue
        tail = j == len(x)
        if tail != (b == len(y)) or (loss and tail != (loss == 'tail')):
            continue
        left = 4 if tail or len(x)-j == 1 else 2
        right = min(2, len(x)-j)
        if (min(i, a) < left or x[i-left:i] != y[a-left:a]
                or x[j:j+right] != y[b:b+right] or (tail and not extra)):
            continue
        anchor = x[i-left:j+right]
        if x.find(anchor) != x.rfind(anchor):
            continue
        word = y[a:b]
        if ((tail and OPEN_END.search(y))
                or not HAN.fullmatch(heard[offsets[a-1]:offsets[b-1+int(not tail)]+1])
                or not safe(x, i, j, word)):
            continue
        if (word[0] == x[i-1] or word[-1] == x[j:j+1]
                or x[:i].endswith(word) or x[j:].startswith(word)):
            continue
        result[i, j] = word
    return result


def candidates(index, x, views, loss):
    a, b = (spans(x, view, loss) for view in views)
    for i, j in sorted(a.keys() & b.keys()):
        u, v = a[i, j], b[i, j]
        if u == v:
            yield i, j, u, True
        elif (len(u) == len(v) and sum(t != s for t, s in zip(u, v)) == 1
              and index.distance(u, v) <= 1):
            # Same syllables with conflicting spellings. Never manufacture a
            # third spelling, and require a clear contextual winner below.
            yield i, j, u, False
            yield i, j, v, False


def evidence_score(model, x, y):
    if hasattr(model, 'evidence') and HAN.fullmatch(x+y):
        score = float(model.evidence(x, y))
        if not 0 <= score <= 1:
            raise ValueError('Invalid review score')
        return score
    return .5


def spelling(model, x, i, j, word, agree):
    old = x[i:j]
    if (not agree or model.index.distance(old, word) > 1
            or any(c not in model.vocab for c in old)):
        return False
    y = x[:i] + word + x[j:]
    before = model.index.support(x, i, j)
    after = model.index.support(y, i, j)
    if before > after:
        return False
    rare = not before and any(model.index.protected(x, t) for t in range(i,j))
    ids = model.encode(x)
    masked = ids.copy()
    masked[i+1:j+1] = [4]*len(word)
    raw, blind, full = model.predict([ids, masked, model.encode(y)])
    gaps = []
    for k in range(i, j):
        if x[k] == y[k]:
            continue
        a, b = model.vocab[x[k]], model.vocab[y[k]]
        if full[k,b] - full[k,a] < 2 or raw[k,a] - raw[k,b] > 5:
            return False
        # The negative Bloom index includes names, rare words and collisions.
        # For a possible hit demand a known replacement and three strong views.
        if rare and (after < 7 or min(row[k,b]-row[k,a] for row in (raw,blind,full)) < 8):
            return False
        gaps.append(blind[k,b]-blind[k,a])
    gain = evidence_score(model, x, y)
    return bool(gaps) and min(gaps) >= (2 if after >= before+2 else 4.5) + 2*(.5-gain)


def confidence(model, x, i, j, word, agree, marked):
    """Joint mask score, leave-one-out support and boundary plausibility."""
    n = len(word)
    y = x[:i] + word + x[j:]
    remain = x[:i] + x[j:]
    tail = j == len(x)
    ids = [model.vocab[c] for c in word]
    raw, rebuilt = model.fill(remain, [(i,n)])
    p = np.maximum(raw, rebuilt)[np.arange(n), ids]
    joint = float(np.exp(np.log(p.clip(1e-12)).mean()))
    seq = model.encode(y)
    rows = []
    for t in range(i+1, i+1+n):
        row = seq.copy()
        row[t] = 4
        rows.append(row)
    logits = model.predict(rows)[np.arange(n), i+np.arange(n)]
    probs = probabilities(logits)[np.arange(n), ids]
    linked = float(np.exp(np.log(probs.clip(1e-12)).mean()))
    tied = model.attached(remain, i, word) >= 5
    score = evidence_score(model, x, y)
    if not agree and not (joint > .015 and linked > .25 and probs.min() > .01):
        return False
    if tail:
        # No right anchor: test whether a pause or a particle was already a
        # natural ending. An independent phrase can be fluent in isolation.
        nxt = probabilities(model.predict([model.encode(remain)[:-1]+[4,3]])[0,-1])
        stop = sum(nxt[model.vocab[c]] for c in STOP if c in model.vocab)
        crossing = model.attached(remain, i, word[0]) >= 5
        connected = tied or crossing or nxt[ids[0]] > .1 or stop < .3
        if not connected and not (marked and score > .65):
            return False
        return ((marked and agree and score>.70 and linked>.002)
                or (tied and (joint > .001 or linked > .015))
                or (joint > .01 and linked > .04)
                or (joint > .0001 and linked > .15 and (score > .6 or crossing or marked))
                or (score > .85 and linked > .01 and joint > 1e-5))
    if (joint > .025 or (tied and linked > .002) or (linked > .15 and joint > .00015)
            or (agree and n>=3 and score>.93 and linked>.02)):
        return True
    _, states = model.hidden([model.encode(remain)])
    loc, _ = model.boundaries([s[0] for s in states])
    return ((loc[i] >= 1 or score > .75 or marked) and (joint > .0001 or linked > .003))


def voiced(pcm, row, glyphs):
    """Reject silent and implausibly short buffers, even with a matching hash."""
    start, end = (int(row[k]*16+.5) for k in ('start','end'))
    clip = np.frombuffer(pcm, dtype='<i2')[start:end]
    count = len(clip)//320
    if count < 15:
        return False
    frames = clip[:count*320].reshape(count,320).astype(np.float32)
    level = frames.std(axis=1)
    floor = max(3., np.percentile(level, 88)*.04)
    return np.count_nonzero(level > floor) >= max(8, 2*glyphs)


def patch(model, draft, row, pcm, views, stats):
    src = row['text']
    if not eligible(src):
        return draft
    x = clean(src)
    surface = clean(draft)
    start = surface.find(x)
    if start < 0 or start != surface.rfind(x):
        return draft
    loss = row.get('loss') if row.get('truncated') is True else None
    if row.get('truncated') is True and loss not in ('internal', 'tail'):
        return draft
    edits = list(candidates(model.index, x, views, loss))
    if not edits or len(edits) > 2:
        return draft
    offsets = [m.start() for m in GLYPH.finditer(draft)]
    original = [m.start() for m in GLYPH.finditer(src)]
    accepted = []
    for i, j, word, agree in edits:
        extra = len(word)-(j-i)
        l = offsets[start+i-1]+1
        r = offsets[start+j-1]+1
        # The initial decoder may punctuate the silence left by a lost
        # packet. Consume one soft break only when it is in the source too,
        # and both reads independently bridge it without punctuation.
        soft = (agree and extra and i==j and j<len(x)
                and src[original[i-1]+1:original[j]] in ('，',',',' ')
                and draft[l:offsets[start+j]]==src[original[i-1]+1:original[j]])
        if (draft[l:r] != x[i:j] or src[original[i-1]+1:original[j-1]+1] != x[i:j]
                or (not soft and j < len(x) and (offsets[start+j] != r or original[j-1]+1 != original[j]))
                or not voiced(pcm, row, len(x)+extra)):
            continue
        if soft:
            r=offsets[start+j]
        out = draft[:l]+word+draft[r:]
        if not permitted(draft, out):
            continue
        model.load()
        if any(c not in model.vocab for c in word):
            continue
        stats['jointChecks'] += 1
        ok = (confidence(model, x, i, j, word, agree, bool(loss)) if extra
              else spelling(model, x, i, j, word, agree))
        if ok:
            accepted.append((out, extra, agree, j == len(x)))
    if len(accepted) != 1:
        return draft
    out, extra, agree, tail = accepted[0]
    if extra:
        stats.update(jointRecovery=1, streamRecovered=1, streamCharacters=extra,
                     streamMulti=int(extra >= 2), complexRestored=int(extra >= 2), tailRestored=int(tail),
                     insideRestored=int(not tail), divergentViews=int(not agree))
    else:
        stats.update(jointRevision=1, voiceRevision=1)
    return out


def reconcile(model, source, draft, segments, pcm, reviews, stats, terms=None):
    """Apply at most one change per intact segment, in a bounded review budget."""
    if (terms or not reviews or not isinstance(pcm, (bytes, bytearray, memoryview))
            or type(segments) not in (list,tuple) or not 1 <= len(segments) <= 160
            or any(stats.get(key) for key in SKIP)
            or len(source) > 3072 or LITERAL.search(source) or forbidden(source)):
        return draft
    try:
        align(source, segments, pcm)
        if assemble(source, segments, {}) is None:
            return draft
        packets = evidence(segments, pcm, reviews, Counter())
    except (ValueError, TypeError, IndexError, KeyError, BufferError, AttributeError, OverflowError):
        return draft
    result = draft
    counts = Counter()
    try:
        for k, views in sorted(packets.items())[:3]:
            if clean(source).count(clean(segments[k]['text'])) == 1:
                result = patch(model, result, segments[k], pcm, views, counts)
    except FAIL:
        stats['streamFallback'] = 1
        return draft
    for field, amount in counts.items():
        stats[field] = stats.get(field, 0)+amount
    return result
