"""Two time-bound lexical readings in successive turns of the *same* WAV.

A prior transcript alone cannot activate this path. Search the live phoneme
track for an unexplained phrase, compare it with words spoken in the preceding
turn, then independently erase each occurrence in the waveform. Only ask the
listener to compare existing text and audio. Never select one spelling here.
"""
import re
from collections import defaultdict
from contextvars import ContextVar
from dataclasses import dataclass
import numpy as np
from audio18 import clean, LITERAL, views
from clockwave19 import milliseconds
from relisten19 import mute

_CAPTURE = ContextVar('turn_recording', default=None)
GRAM = re.compile(r'[一-鿿]{3,}')
SOFT = re.compile(r'[我咱他她它您你们的而且就着啊哦呃嗨还了这哪那些吗吧嘛个呢呀噢对哈嗯噫么]')
BOUND = re.compile(r'不要改|不要动|别动|原原本本|逐[句字]|一字不|勿改|照录|录音证据|书记员|保持原|一字都|'
                   r'地址|保密|身份证|收件|取件|寄往|邮寄|信用卡|门牌|验证码|姓名|签名|汇款|转账|付款|密码|用药|手术|医嘱')
BLOCK = ('hiddenSpeech','presence','multipleSpeakers','overlap','important','interrupted',
         'silent','staleAudio','verbatim','keepTerm','keepPriorScope','keepRecord','incompleteCheck',
         'wrongSpeaker','mismatch','protected','accepted')


@dataclass(frozen=True)
class Turn:
    segment: int
    offset: int         # absolute byte offset in the same PCM input
    pcm: bytes
    text: str
    track: object


def capture(pcm, track):
    slot = _CAPTURE.get()
    if slot and len(slot) == 1 and slot[0] == pcm:
        slot.append(track)


def grams(s, index):
    for m in GRAM.finditer(s):
        segment = m[0]
        for i in range(len(segment) - 2):
            for j in range(i + 3, min(len(segment), i + 5) + 1):
                word = segment[i:j]
                if SOFT.search(word) or len(set(word)) < len(word) - 1 or s.count(word) != 1:
                    continue
                if all(index.get(c) for c in word):
                    yield word, m.start() + i


def path(logp, phones, lo, hi):
    """Maximum joint log probability with one distinct frame per syllable."""
    if not (0 <= lo < hi <= len(logp)) or hi - lo < len(phones):
        return []
    cost = np.full((hi - lo + 1,), -np.inf)
    states = [[] for _ in cost]
    cost[0] = 0
    for phonemes in phones:
        if not phonemes:
            return []
        scores = logp[lo:hi, list(phonemes)].max(axis=1)
        best, sequence = -np.inf, []
        updated = np.full_like(cost, -np.inf)
        paths = [[] for _ in cost]
        for i, value in enumerate(scores):
            if cost[i] > best:
                best, sequence = cost[i], states[i]
            if np.isfinite(best):
                updated[i + 1] = best + value
                paths[i + 1] = sequence + [(lo + i, float(value))]
        cost, states = updated, paths
    return states[int(cost.argmax())]


def sites(track, prior, text):
    lexicon = track.alphabet.mapping
    words = defaultdict(list)
    for word, offset in grams(prior, lexicon):
        if word in text:
            continue
        for ph in lexicon[word[0]]:
            words[ph].append((word, offset))
    if not words:
        return
    units, _, matches = track.hypotheses(text)
    events, mapping = track.events, dict(matches)
    x = ''.join(u.value for u in units)
    if len(units) != len(x) or not re.fullmatch('[一-鿿]{5,128}', x):
        return
    for p in range(1, len(units) - 2):
        if p - 1 not in mapping:
            continue
        start = mapping[p - 1] + 1
        if p in mapping and start != mapping[p]:
            continue
        if (start >= len(events) or events[start].probability < .38 or
                events[start].phone not in words):
            continue
        for end in range(p + 2, min(p + 6, len(units) - 1) + 1):
            if end not in mapping or sum(i not in mapping for i in range(p, end)) < 2:
                continue
            if not 1 <= mapping[end] - start <= 6:
                continue
            a, b = units[p].start, units[end - 1].end
            if b - a != end - p or text.count(text[a:b]) != 1:
                continue
            left, right = events[start - 1], events[mapping[end]]
            if min(left.probability, right.probability) < .24 or right.frame - left.frame > 20:
                continue
            lo, hi = left.frame + 1, right.frame
            if hi - lo < 3 or float(track.simultaneous[lo:hi, 0].max()) > .22:
                continue
            for word, offset in words[events[start].phone]:
                if abs(len(word) - end + p) > 1 or set(word) & set(x[p:end]):
                    continue
                if word[-1] == x[end] or word[0] == x[p - 1]:
                    continue
                if not all(lexicon.get(c) for c in x[p:end]):
                    continue
                frames = path(track.logp, [lexicon[c] for c in word], lo, hi)
                if not frames or min(r[1] for r in frames) < -6 or np.mean([r[1] for r in frames]) < -4.2:
                    continue
                initial, rival = track.likelihood(x), track.likelihood(x[:p] + word + x[end:])
                if initial is None or rival is None or rival - initial < 2.5:
                    continue
                yield word, offset, text[a:b], frames


def preceding(turn, pos, word):
    track = turn.track
    units, _, pairs = track.hypotheses(turn.text)
    mapping = dict(pairs)
    i = next((i for i, u in enumerate(units) if u.start == pos), None)
    if i is None or i not in mapping:
        return
    if sum(k in mapping for k in range(i, i + len(word))) < len(word) - 1:
        return
    beg = track.events[mapping[i]].frame
    end = min(len(track.logp), beg + len(word) * 3)
    if i + len(word) in mapping:
        end = min(end, track.events[mapping[i + len(word)]].frame)
    if beg >= end or float(track.simultaneous[beg:end, 0].max()) > .16:
        return
    frames = path(track.logp, [track.alphabet.mapping[c] for c in word], beg, end)
    if (frames and frames[0][0] == beg and min(r[1] for r in frames) > -3.5
            and sum(r[1] > -1 for r in frames) >= len(word) - 1):
        return frames


def linked(tap, turn, frames, word):
    first, last = frames[0][0], frames[-1][0]
    a, b = milliseconds(first) - 145, milliseconds(last) + 145
    n = len(turn.pcm) // 32
    shift = max(540, b - a)
    if a < shift or b + shift >= n or b - a > 1050:
        return
    probes = tap.batch([mute(turn.pcm, a + off, b + off)
                        for off in (-shift, shift, -50, 0, 50)])
    sequence = [turn.track.alphabet.mapping[c] for c in word]
    means = []
    for track in probes:
        found = path(track.logp, sequence, first - 1, last + 2)
        if len(found) != len(word):
            return
        means.append(float(np.mean([z for _, z in found])))
    if (len(means) != 5 or min(means[:2]) < -4 or
            min(means[:2]) - max(means[2:]) < 2.5 or max(means[2:]) > -5.):
        return
    return [turn.offset // 32 + max(0, a - 640), turn.offset // 32 + min(n, b + 720)]


def compare(editor, recognizer, previous, current):
    if (previous.offset + len(previous.pcm) != current.offset or
            previous.segment + 1 != current.segment):
        return
    options = list(sites(current.track, previous.text, current.text))
    if len(options) != 1:
        return
    word, pos, old, frames = options[0]
    before = preceding(previous, pos, word)
    if not before:
        return
    def assess(tap):
        earlier = linked(tap, previous, before, word)
        if earlier:
            now = linked(tap, current, frames, word)
            if now:
                return earlier, now
    timing = editor._listen(recognizer.models, assess)
    if not timing:
        return
    # The proposed source must be independently audible in the preceding
    # turn, without revealing either spelling to the recognizer.
    if any(t.count(word) != 1 for t in (recognizer.decode(v) for v in list(views(previous.pcm))[1:])):
        return
    earlier, now = timing
    return dict(kind='compare', segment=current.segment, startMs=now[0], endMs=now[1],
                compareMs=earlier, earlier=word, current=old)


class Pairing:
    def __init__(self, enabled):
        self.previous = None
        self.enabled = enabled

    def recognize(self, method, editor, pcm, recognizer, **kwargs):
        if not self.enabled:
            return method(editor, pcm, recognizer, **kwargs), None
        record = [pcm]
        token = _CAPTURE.set(record)
        try:
            result = method(editor, pcm, recognizer, **kwargs)
            return result, record[1] if len(record) == 2 else None
        finally:
            _CAPTURE.reset(token)
            record.clear()

    def check(self, editor, recognizer, pcm, offset, segment, track, text, y, info):
        previous, self.previous = self.previous, None
        if (not self.enabled or not text or text != y or len(text) > 160 or
                getattr(track, 'simultaneous', None) is None or
                any(info.get(k) for k in BLOCK) or LITERAL.search(text) or BOUND.search(text) or
                not hasattr(editor, '_listen') or not hasattr(recognizer, 'models')):
            return
        self.previous = Turn(segment, offset, pcm, text, track)
        if previous is not None:
            return compare(editor, recognizer, previous, self.previous)
