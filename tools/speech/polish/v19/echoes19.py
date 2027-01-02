"""Joint spelling of a repeated homophone in two different contexts.

Audio alone cannot resolve the spelling. Require an entire second rendering,
aligned audio for every instance, very strong masked preference without any
of the disputed characters, and independent local context at each site.
Reject contradictory whole transcripts. Never patch just one site.
"""
import re
import numpy as np
from audio18 import clean, LITERAL, NAME_BEFORE, NAME_AFTER, CRITICAL, NOISE
from choices19 import RISK, OPEN
from lexical19 import VULNERABLE, frequency
from support19 import SENSITIVE, REPEATED
from listen19 import moment

STOP = re.compile(r'说错|不对|改成|口误|还没|读音|其实叫|姓|品牌|演员|老师|先生|小姐|同事|女士|署名|昵称|名字|'
                  r'读作|写成|原文|别名|标签|人名|网名|地址|账号|单位叫|证号|改口|照读|故意|特意|称作|起名|逐字|发给|记者|'
                  r'简称|称为|拼写|笔名|社团|酒店|学校|公司|机构|大学|集团|花园|门店|公园|广场|体育馆|医院|大厦|机场|社区|'
                  r'两种|说的是|也叫|词典|原字|错别字|两家|分别叫|谐音|混淆|分别是|不一样|别统一|要区分|名字|原样|别改|保留|'
                  r'两个人|不同的|另一个|叫做|不是一个|对比|对照|双方|代号|人家叫|验证码')
EXCLUDE = re.compile(r'[你我他她它祂的是得地给和而也不没非别未无莫勿否先后再要买卖上下借贷去来该能可以还是才又及'
                     r'啊呢呗嘛吧呀吗这那们谁别闹个了着让想请向说好做作就如只像与把有都哦嗯呃啦的话咱很每所用人'
                     r'路里区号小老阿总员师长省街镇市县村姓零〇两一二三四五六七八九十百千万亿]')


def protected(s):
    return any(q.search(s) for q in (STOP, LITERAL, VULNERABLE, SENSITIVE, RISK, NOISE, REPEATED))


def readings(index, x, y):
    """Only one atom may differ, with the same reading in every occurrence."""
    if len(x) != len(y) or y == x or protected(y) or CRITICAL.findall(x) != CRITICAL.findall(y):
        return
    changes = [i for i, (a, b) in enumerate(zip(x,y)) if a != b]
    if not 2 <= len(changes) <= 3 or changes[0] < 2 or changes[-1] > len(x)-5:
        return
    a, b = x[changes[0]], y[changes[0]]
    if (EXCLUDE.search(a+b) or len(index.p.get(a, ())) != 1 or index.p.get(a) != index.p.get(b)
            or any(x[i] != a or y[i] != b for i in changes)):
        return
    if any(j-i < 7 for i, j in zip(changes, changes[1:])):
        return
    for i in changes:
        if NAME_BEFORE.search(x[:i]) or NAME_AFTER.match(x[i+1:]):
            return
    for shift in (0,-1):
        starts = [i+shift for i in changes]
        old, new = x[starts[0]:starts[0]+2], y[starts[0]:starts[0]+2]
        if (len(set(old)) < 2 or len(set(new)) < 2 or EXCLUDE.search(old+new)
                or x.count(old) != len(starts) or new in x or old in y or x.replace(old,new) != y):
            continue
        # An identical clause twice provides only one semantic clue.
        left = {x[i-2:i] for i in starts}
        right = {x[i+2:i+4] for i in starts}
        if len(left) != len(starts) or len(right) != len(starts):
            continue
        yield tuple(changes), old, new, tuple(starts)


def confidence(editor, x, y, places):
    model = editor.semantic.load()
    ids = model.encode(x)
    alt = model.encode(y)
    if (len(ids) != len(x)+2 or len(alt) != len(ids) or
            any(min(ids[i+1],alt[i+1]) < 5 or frequency(editor,x,i) for i in places)):
        return
    if not editor.heard_spelling(x, y) or editor.keep_entity(x, y):
        return
    row = ids.copy()
    for i in places:
        row[i+1] = 4
    # No proposed spelling is visible in the global or isolated probes.
    tests = [row]
    sites = []
    for j, i in enumerate(places):
        start = max(0, i-6, (places[j-1]+i)//2+1 if j else 0)
        end = min(len(x), i+9, (i+places[j+1])//2+1 if j+1 < len(places) else len(x))
        z = model.encode(x[start:end])
        z[i+1-start] = 4
        sites.append(i-start)
        tests.append(z)
    results = model.predict(tests)
    margins = []
    for i, site, isolated in zip(places, sites, results[1:]):
        for p, threshold in ((results[0][i], 7.), (isolated[site], 1.8)):
            gap = float(p[alt[i+1]]-p[ids[i+1]])
            if not np.isfinite(p).all() or int(np.argmax(p)) != alt[i+1] or gap < threshold:
                return
            margins.append(gap)
    return min(margins)


def proposals(editor, track, text, alternates):
    if len(alternates) != 2 or not 16 <= len(text) <= 120 or not OPEN.fullmatch(text) or protected(text):
        return
    x = clean(text)
    if not 15 <= len(x) <= 94:
        return
    peer = [clean(z) for z in alternates]
    if any(len(t) != len(x) for t in peer) or len(set(peer)-{x}) != 1:
        return
    y = next(t for t in peer if t != x)
    positions = [m.start() for m in re.finditer('[一-鿿]', text)]
    if len(positions) != len(x):
        return
    for places, old, new, starts in readings(editor.index, x, y):
        if any(text[positions[i]:positions[i]+2] != old for i in starts):
            continue
        units, _, pairs = track.hypotheses(text)
        if len(units) != len(x) or len(pairs) < .88*len(units):
            continue
        mapping = dict(pairs)
        if any(k not in mapping or track.events[mapping[k]].probability < .48
               for i in starts for k in range(i-1,i+3)):
            continue
        side = getattr(track, "simultaneous", None)
        if (side is None or any(float(np.max(side[max(0,track.events[mapping[i]].frame-2):
                                                   track.events[mapping[i+1]].frame+3,:2])) > .20 for i in starts)):
            continue
        if any(mapping[i+2]-mapping[i-1] != 3 for i in starts):
            continue
        delta = confidence(editor, x, y, places)
        if delta is None:
            continue
        candidate = list(text)
        for i in places:
            candidate[positions[i]] = y[i]
        output = ''.join(candidate)
        if clean(output) != y or track.alphabet.phones(text) != track.alphabet.phones(output):
            continue
        centers = [moment(track.events[mapping[i]])//16 for i in starts]
        yield output, centers, old, new, peer.count(y), delta, starts


def focused(raw, centers):
    """Disjoint excerpts. No other occurrence can act as a prompt."""
    n = len(raw)//32
    for k, t in enumerate(centers):
        left = (centers[k-1]+t)//2 + 90 if k else 0
        right = (t+centers[k+1])//2 + 90 if k+1 < len(centers) else n
        if t-left < 440 or right-t < 680:
            return
        for pre, post in ((1150, 1470), (700, 1200), (1500, 1830)):
            a = max(left, t-pre)
            b = min(right, t+post)
            yield k, raw[32*a:32*b]


def verify(editor, track, raw, text, alternates, rec):
    proposals0 = list(proposals(editor, track, text, alternates))
    if len(proposals0) != 1:
        return
    output, centers, old, new, votes, margin, starts = proposals0[0]
    crops = list(focused(raw, centers))
    if len(crops) != 3*len(centers):
        return
    wins = [0]*len(centers)
    phones = [0]*len(centers)
    x = clean(text)
    seen = set()
    for site, clip in crops:
        if clip not in seen:
            seen.add(clip)
            answer = clean(rec.decode(clip))
            # A homophone does not distinguish the intended writing. A
            # reading of either spelling may verify only the local sound and
            # its own following context. A third word cannot cast a vote.
            tail = x[starts[site]+2:starts[site]+4]
            if answer.count(new)+answer.count(old) != 1:
                continue
            wins[site] += int(new+tail in answer)
            phones[site] += int(new+tail in answer or old+tail in answer)
    if (min(phones) < 2 or sum(wins) < len(centers) or max(wins) < 2
            or (min(wins) < 1 and margin < 12.)):
        return
    return output, dict(spellingVerified=1, repeatedSpelling=len(centers),
                        isolatedVotes=sum(wins), isolatedSounds=sum(phones), agreement=votes, windows=len(seen),
                        maskMargin=round(margin,3))



