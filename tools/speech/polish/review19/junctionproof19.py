"""Restore only a corroborated insertion at a spurious sentence break.

This path is for a submitted draft plus the corresponding complete PCM.
No partition schedule, timestamps, reference transcript or session state.
The user keeps every lexical character. Only the full stop between the two
anchors can be repunctuated. A failed test leaves the previous audit intact.
"""
import re

import numpy as np
from audio18 import clean, NOISE, CRITICAL
from phase19 import PHASES, ORIGINAL, audio_views
from relisten19 import mute
import boundarylex19 as lexical
import rejoin19 as joint


# Completions that introduce a role, quantity, obligation or qualification
# can completely invert a short instruction even without an explicit number.
INTENT = re.compile(
    r'转账|转款|打款|发给|发出|投递|转交|通知|保密|人名|地名|姓名|公司名|项目名|口令|命令|期限|剂量|'
    r'保留|照录|照写|逐字|转述|不要动|原文|别改|原话|删除|输入|引号|代号|转发|报价|指令|改成|确认|撤销|'
    r'约定|负责|签字|签收|签订|承诺|密码|绑定|同意|拒绝|批准|授权|审批|账户|价格|交易|身份证|处方|用量|服药')
QUALIFIER = re.compile(
    r'可能|大概|大约|所有|至少|最多|以后|之前|之后|只有|可以|或者|允许|同意|无法|除非|如果|但是|'
    r'不能|禁止|停止|并非|还是|并且|没有|应该|不用|需要|取消|建议|大致|差不多|仅限|包括|预计|已经|'
    r'同名|叫做|公司|姓名|先生|女士|老师|主任|经理|负责人|医生|教授|合同|担保|保密|银行|付款|支付')
SINGLE = re.compile(r'[之乎者也吗吧嘛了啊呀呢吧哦嗯阿哎哈么儿子其乎都和或但与就则且才及是有会能愿想应宜准已仍再还可的地得对到以将要把给成来往也在真最全很先又谁被及如让做送删发收转签订交钱等]')


def candidate(text, views, info):
    if (len(views) != 3 or '。' not in text[:-2] or info.get('manual')
            or any(info.get(k) for k in lexical.PROTECTED)
            or any(info.get(k) for k in ('keepRestart', 'keepInterjection', 'keepSpelling',
                                         'reviewMs', 'keepNumber', 'keepName', 'keepLiteral'))
            or INTENT.search(text)):
        return
    g = lexical.propose(text, views)
    if not g or min(g.left, g.right) < 3 or g.left + g.right < 11:
        return
    p, w = g.p, g.word
    if (len(w) > 4 or w in g.x or INTENT.search(g.y) or SINGLE.fullmatch(w)
            or NOISE.search(g.out) or CRITICAL.findall(g.x) != CRITICAL.findall(g.y)
            or QUALIFIER.findall(g.x) != QUALIFIER.findall(g.y)
            or g.x.count(g.x[p-3:p+3]) != 1 or not joint.permitted(g.out)
            or any(clean(v) != g.y for v in views)):
        return
    # The word must be unique and away from a quotation, name, unit, count
    # or repeated fragment. Constrain the punctuation change to the join.
    if g.y.count(w) != 1 or re.search(r'([一-鿿]{1,3})\1', g.x[p-3:p] + w + g.x[p:p+3]):
        return
    return joint.Gap(g.x, g.y, g.out, w, p, g.left, g.right, False, False, False)


def evidence(t, gap, plan, duration):
    site = joint.trace(t, gap, plan, duration)
    if not site or site['edge'] != 2 or not site['match'] or site['weak'] < .65:
        return
    if site['gain'] < max(4., 2.8 * len(gap.word)) or not np.isfinite(list(site.values())).all():
        return
    return site


def support(s, g):
    if not s or NOISE.search(s):
        return -2
    y = clean(s)
    if g.word not in y:
        return -1
    i = g.index
    return max(d for d in range(min(4, g.left, g.right)+1)
               if g.x[i-d:i] + g.word + g.x[i:i+d] in y)


def check(editor, rec, pcm, listener, text, views, info):
    ms = len(pcm) // 32
    if not (1800 <= ms <= 21500 and hasattr(rec, 'models') and hasattr(editor, 'shifted')):
        return
    if info.get('manual'):
        return contrast(editor, rec, pcm, listener, text, views, info)
    g = candidate(text, views, info)
    if not g:
        return
    t = listener(pcm) if listener is not None else editor.acoustic(rec.models, pcm)
    site = evidence(t, g, ORIGINAL, ms)
    if (not site or site['weak'] < .83 or site['gain'] < max(6., 3.5 * len(g.word))
            or getattr(t, 'simultaneous', None) is None):
        return
    width = site['end'] - site['start']
    lo = site['start'] + int(.12 * width)
    hi = site['end'] - int(.10 * width)
    shift = max(hi-lo+122, 315)
    if not 105 <= hi-lo <= 820 or min(lo, ms-hi) < shift + 80:
        return
    space = t.simultaneous[max(0, lo//80-2):hi//80+4, :2]
    if not space.size or not np.isfinite(space).all() or space.max() > .14:
        return
    # Require agreement on the lexical content *with* immediate neighbours
    # in independently decoded crops, not just a fluent word in a long turn.
    votes = [support(rec.decode(chunk), g) for chunk in joint.crop(pcm, lo, hi)]
    if (len(votes) != 6 or min(votes) < 0 or sum(v >= 1 for v in votes) < 5
            or sum(v >= 2 for v in votes) < 3 or sum(v >= 3 for v in votes) < 2):
        return
    controls = []
    for offset in (0, -shift, shift):
        cut = mute(pcm, lo+offset, hi+offset)
        excerpt = next(joint.crop(cut, lo, hi), None)
        if not excerpt:
            return
        hit = support(rec.decode(excerpt), g)
        if (not offset and hit != -1) or (offset and hit < 0):
            return
        controls.append(hit)
    if max(controls[1:]) < 1:
        return
    waves = list(audio_views(pcm))
    if len(waves) != len(PHASES):
        return
    others = editor.shifted(rec.models, waves)
    if not others or len(others) != len(PHASES):
        return
    agrees = [site]
    for other, phase in zip(others, PHASES):
        check = evidence(other, g, phase, ms)
        if check and max(abs(site[k] - check[k]) for k in ('start', 'end')) <= 120:
            agrees.append(check)
    if len(agrees) < 5:
        return
    multi = int(len(g.word) > 1)
    return g.out, dict(review=1, detected=1, agreement=3, accepted=1, added=len(g.word),
                       possibleMulti=multi, multi=multi, verifiedJoin=1, acousticJoin=1,
                       localVotes=sum(v >= 1 for v in votes), muteControls=3,
                       ctcGain=round(site['gain'], 3), acousticVotes=len(agrees), windows=9,
                       reviewMs=[max(0, lo-320), min(ms, hi+320)])


def reviewable(text, views, info):
    """Only reopen a localized lexical cue. A disputed fact remains manual."""
    if (not info.get('manual') or info.get('agreement') != 3 or not info.get('multi')
            or not (info.get('boundaryRead') or info.get('localSeam'))
            or any(info.get(k) for k in lexical.PROTECTED)
            or not info.get('reviewMs') or '。' not in text[:-2] or len(views) != 3):
        return
    proposals = list(joint.propose(text, views))
    if len(proposals) != 1:
        return
    g = proposals[0]
    p, w = g.index, g.word
    if (g.broken or g.mixed or g.caution or min(g.left, g.right) < 1
            or max(g.left, g.right) < 4 or g.left + g.right < 10
            or not 2 <= len(w) <= 5 or w in g.x or g.y.count(w) != 1
            or lexical.COMMAND.search(g.y) or lexical.SENSITIVE.search(g.y)
            or INTENT.search(g.y) or re.search(r'价款|安全|医疗|手术|疾病|症状|提议|贷款|支付|提前|取消|同意|拒绝', g.y)
            or QUALIFIER.findall(g.x) != QUALIFIER.findall(g.y)
            or not lexical.words(g.x, p, w)):
        return
    # A code away from the disputed phrase must remain byte-for-byte intact.
    # Forbid even a nearby Latin character, irrespective of aggregate score.
    if (min(p, len(g.x)-p) < 4 or not joint.HAN.fullmatch(g.x[p-4:p+4])
            or CRITICAL.findall(g.x) != CRITICAL.findall(g.y)):
        return
    return g


def contrast(editor, rec, pcm, listener, text, views, info):
    """Ask the original ASR whether this word depends on this exact sound."""
    if (not hasattr(editor, 'attribution') or not hasattr(rec, 'mandarin')
            or not 2300 <= len(pcm)//32 <= 18000):
        return
    g = reviewable(text, views, info)
    if g is None:
        return
    ms = len(pcm)//32
    track = listener(pcm) if listener is not None else editor.acoustic(rec.models, pcm)
    if getattr(track, 'simultaneous', None) is None:
        return
    waves = list(audio_views(pcm))
    if len(waves) != len(PHASES):
        return
    others = editor.shifted(rec.models, waves)
    if not others or len(others) != len(PHASES):
        return
    paths = [joint.trace(t, g, plan, ms) for t, plan in
             zip([track, *others], (ORIGINAL, *PHASES), strict=True)]
    active = [a for a in paths if a]
    aligned = sum(a['match'] for a in active)
    if (len(active) < 5 or aligned < 4 or not paths[0] or not paths[0]['match']
            or any(not a['edge'] or not np.isfinite(list(a.values())).all() for a in active)):
        return
    narrow = min(g.left, g.right) < 3
    incomplete = min(a['edge'] for a in active) < 2
    gain = float(np.median([a['gain'] for a in active]))
    if (gain < max(6., 3.*len(g.word)) or (narrow and (aligned < 5 or incomplete))
            or (incomplete and (aligned < 5 or gain < 10.))):
        return
    lo, hi = (int(np.median([a[key] for a in active])) for key in ('start', 'end'))
    margin = min(50, int((hi-lo)*.1))
    lo += margin
    hi -= margin
    lower, upper = info['reviewMs']
    shift = hi-lo+150
    if (not lower <= lo < hi <= upper or not 140 <= hi-lo <= 810
            or min(lo, ms-hi) < shift+40):
        return
    side = track.simultaneous[max(0, lo//80-2):hi//80+4, :2]
    if not side.size or not np.isfinite(side).all() or side.max() > .14:
        return
    from hearagain19 import warp, PASSES
    a, b = max(0, lo-1450), min(ms, hi+1550)

    def test(wave, count):
        piece = wave[a*32:b*32]
        return [support(rec.mandarin(warp(piece, *plan)), g) for plan in PASSES[:count]]

    votes = test(pcm, 6)
    if min(votes) < (1 if narrow else 2):
        return
    if test(mute(pcm, lo, hi), 3) != [-1]*3:
        return
    for d in (-shift, shift):
        if min(test(mute(pcm, lo+d, hi+d), 3)) < 0:
            return
    proof = editor.attribution(rec.models, pcm, g.x, g.y, lo, hi, phases=True, extended=True)
    if not proof or len(proof) != 4 or any(len(p) != 6 or not np.isfinite(p).all() for p in proof):
        return
    base, muted, _, control = map(np.asarray, proof)
    if (min(base) < (15. if narrow else 7.) or max(muted) > -4.
            or min(base-muted) < 18. or min(control) < 12. or np.median(control) < 16.):
        return
    return g.out, dict(accepted=1, added=len(g.word), review=1, multi=1, agreement=3,
                       detected=1, possibleMulti=1, verifiedJoin=1, pairedJoin=1,
                       ctcGain=round(gain, 3), acousticVotes=aligned, localVotes=6,
                       maskedDrop=round(float(np.median(base-muted)), 3),
                       specific=round(float(np.median(control)), 3), muteControls=9,
                       windows=info.get('windows', 0)+15, reviewMs=[lower, upper])
