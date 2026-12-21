"""Locate an omitted phrase when the two readings also disagree on a
nearby word. No alternative is exported, even in advanced review mode.

A speaker, title, date, number or commitment may not be changed here.
Neither the position nor the length of the missing word is supplied.
"""
from dataclasses import dataclass
import re
import numpy as np

from audio18 import clean, LITERAL, NOISE, review as reread, signature
from hearagain19 import NORMAL, HAN, PASSES, warp, moment, mute, SKIP

TITLE = re.compile(r'([一-鿿]{2,8})《([一-鿿]{2,10})》([一-鿿]{0,5})[，。,？！?!]?$')
MODAL = '嘛呀吧啊呢哎呗'
GROUPS = '我们 他们 她们 咱们 你们'.split()
SAID = re.compile(r'全文|原话|标题|译名|全称|名字|念作|读作|作品|版本|书名|发音|别动|保留|就是叫|那本|这本')


@dataclass(frozen=True)
class Spot:
    mode: str
    i: int
    j: int
    start: int
    stop: int


def spots(track,x,n):
    units,_,path=track.hypotheses(x)
    length=len(x)
    if len(units)!=length or not path or len(path)<length*.55:
        return
    q=len(path)/length
    ev=track.events
    for (a,l),(b,r) in zip(path,[*path[1:],(length,len(ev))]):
        i,j=a+1,b
        if i>=j or not i:
            continue
        start=moment(ev[l])//16
        end=moment(ev[r])//16 if b<length else n
        duration=end-start
        if not 225<=duration<=1400:
            continue
        scores=[u.probability for u in ev[l+1:r]]
        if j==length:
            # A weak ending with an extra residual phonetic event. Require
            # agreement about spoken material beyond the last strong anchor.
            if (1<=j-i<=3 and i>=6 and len(scores) in (1,2) and max(scores)<.5
                    and 320<=duration<1030 and ev[l].probability<.54):
                yield Spot('tail',max(0,i-1),j,max(0,start-130),n)
            continue
        bound=min(ev[l].probability,ev[r].probability)
        if (j==i+1 and x[i] in '你我他她咱您' and q>=.72 and not scores and bound>=.26
                and duration<700 and length-j>=3 and x[i+1]!='们'):
            yield Spot('person',i,j,start+45,end-30)
        elif (j==i+1 and length-j>=2 and i>=2 and 2<=len(scores)<=4
                and sum(v>.65 for v in scores)>=2 and bound>=.4 and q>=.67):
            yield Spot('inner',i,j,start+45,end-35)


def audible(track,pcm,s,limit=.37):
    aux=getattr(track,'simultaneous',None)
    if aux is None or s.stop-s.start<135:
        return False
    speech=aux[max(0,s.start//80-1):s.stop//80+2,:2]
    if not len(speech) or not np.isfinite(speech).all() or float(speech.max())>limit:
        return False
    samples=np.frombuffer(pcm,'<i2').astype('f')
    amplitude=np.sqrt((samples[:len(samples)//320*320].reshape(-1,320)**2).mean(1))
    where=amplitude[s.start//20:s.stop//20]
    if len(where)<6:
        return False
    loud=float(np.quantile(amplitude,.85))
    return loud>=30 and np.median(where)>=loud*.15 and np.quantile(where,.8)>=loud*.36


def tag(trace,s,n,hits):
    return dict(trace,review=1,detected=1,possibleMulti=1,manual=1,gapReview=1,
                voiceDispute=1,voiceReason=s.mode,variantVotes=hits,
                reviewMs=[max(0,s.start-340),min(n,s.stop+345)])


def hearings(rec,raw):
    for speed,pad in PASSES:
        yield clean(rec.mandarin(warp(raw,speed,pad)))


def cut(pcm,s):
    return pcm[max(0,s.start-650)*32:(s.stop+730)*32]


def prefix_suffix(v,x,s):
    m=len(v)-len(x)+s.j-s.i
    if not 1<=m<=6 or (v[:s.i],v[s.i+m:])!=(x[:s.i],x[s.j:]):
        return ''
    return v[s.i:s.i+m]


def changed(rec,pcm,x,s,peers):
    # Plural vs different speaker without a reliable phone match.
    if s.mode=='person':
        stem=x.rstrip(MODAL)
        choices={prefix_suffix(t.rstrip(MODAL),stem,s) for t in peers}
        if len(choices)!=1:
            return
        word=choices.pop()
        if word not in GROUPS or word in x:
            return
        bar=x[s.i-1]+word+x[s.j]
        votes=sum(bar in p for p in hearings(rec,cut(pcm,s)))
        if votes<4:
            return
        full=sum(prefix_suffix(p.rstrip(MODAL),stem,s)==word for p in hearings(rec,pcm))
        if full<4:
            return
        silent=mute(pcm,s.start,s.stop)
        if not any(word in clean(rec.mandarin(warp(silent,*v))) for v in PASSES[:3]):
            return full

    if s.mode=='tail':
        anchor=x[s.i-3:s.i]
        if x.count(anchor)!=1 or len(set(anchor))<2:
            return
        def ending(t):
            y=t.rpartition(anchor)[2]
            if len(t)>len(x) and 1+s.j-s.i<=len(y)<=6 and y not in x and HAN.fullmatch(y):
                return y
        endings=[ending(p) for p in peers]
        if not all(endings):
            return
        suffix={p[-2:] for p in endings}
        if any(v in x for v in suffix):
            return
        near=sum(any(v in line for v in suffix) for line in hearings(rec,cut(pcm,s)))
        if near<2:
            return
        count=sum(ending(line) in endings for line in hearings(rec,pcm))
        if count<2:
            return
        if not any(v in clean(rec.mandarin(warp(mute(pcm,s.start,s.stop),*rate)))
                   for v in suffix for rate in PASSES[:2]):
            return count

    if s.mode=='inner':
        alternatives=[prefix_suffix(t,x,s) for t in peers]
        if (not all(alternatives) or max(map(len,alternatives))<2 or
                any(t==x[s.i:s.j] or not HAN.fullmatch(t) for t in alternatives)):
            return
        left=x[s.i-2:s.i]
        # "的" can attach to a title or disappear at this type of gap.
        # Anchor on the next two stable characters, ignore the particle
        # in all readings (including the original and the control).
        particle=x[s.j]=='的' and len(x)-s.j>=3
        b=s.j+int(particle)
        right=x[b:b+2]
        if x.count(left)!=1 or x.count(right)!=1:
            return
        def different(v):
            if v.count(left)!=1 or v.count(right)!=1:
                return False
            mid=v.partition(left)[2].partition(right)[0]
            if particle:
                mid=mid.removesuffix('的')
            return 1<=len(mid)<=5 and mid not in x and HAN.fullmatch(mid) is not None and (len(mid)>1 or s.i>=3 and particle)
        votes=sum(different(t) for t in hearings(rec,pcm))
        if votes<3:
            return
        if sum(different(t) for t in hearings(rec,cut(pcm,s)))<3:
            return
        if not any(different(clean(rec.mandarin(warp(mute(pcm,s.start,s.stop),*v)))) for v in PASSES[:3]):
            return votes


def collect(rec,pcm,text,packet):
    batch=packet or reread(rec,pcm,initial=text)
    if batch.get('id')!=signature(pcm) or batch['heard'][0]!=text or len(batch['heard'])!=3:
        return
    other=batch['heard'][1:]
    if any(not NORMAL.fullmatch(p) or NOISE.search(p) for p in other):
        return
    return list(map(clean,other))


OPEN = re.compile(r'^[嗯呃哎啊那](?:那[个些种]|这[个些种]|今天|现在|刚才|接着|还是|首先|已经|也是|开始|还要|就先)')
PARTY = re.compile(r'签订|签约|协议|合同|交付|委托|对接|协商|汇款|授权|签署|合作|分工|付款|负责|收款|担保')


def brief_opening(rec, track, pcm, x):
    """Compressed speaker reference at a hesitation. Never insert it.

    Run two different free decodes ending near the following words, then
    erase only the onset. An acknowledgement may be from another person.
    Never export the candidate, even when all local crops agree.
    """
    n = len(pcm)//32
    if not OPEN.match(x) or len(x) > 42 or not 1250 <= n <= 9000:
        return
    _, _, path = track.hypotheses(x)
    if len(path) < .8*len(x) or list(path[:3]) != [(0,0),(1,1),(2,2)]:
        return
    events = track.events[:3]
    if len(events) != 3 or min(z.probability for z in events) < .60:
        return
    a, b, c = [moment(z)//16 for z in events]
    if not (125 <= a <= 490 and 238 <= b-a <= 510 and c-b <= 260):
        return
    lo = max(0, a-80)
    hi = b-40
    spot = Spot('opening', 0, 1, lo, hi)
    if not audible(track, pcm, spot, .15):
        return
    tail = x[1:3]
    short, long = min(n, c+160), min(n, c+380)
    if long-short < 130:
        return
    def votes(data):
        rows = list(hearings(rec, data))
        for word in GROUPS:
            key = word+tail
            if word not in x and sum(v.count(key) == 1 for v in rows) >= 5:
                return word
    first = votes(pcm[:short*32])
    if not first or votes(pcm[:long*32]) != first:
        return
    control = list(hearings(rec, mute(pcm, lo, hi)[:long*32]))
    if (not any(any(w in v for w in GROUPS) for v in control)
            and sum(tail in v for v in control) >= 4):
        return tag({}, spot, n, 10)


def weak_party(rec, track, pcm, x):
    """Flag a poorly aligned link before a contract party for playback."""
    if not PARTY.search(x):
        return
    _, _, path = track.hypotheses(x)
    if len(path) < .55*len(x):
        return
    eligible = []
    ev = track.events
    for (p, l), (q, r) in zip(path, path[1:]):
        missing = q-p-1
        if (not 1 <= missing <= 3 or x[q-1] not in '和与同跟给'
                or min(p, len(x)-q) < 2 or not missing < r-l-1 <= 5
                or min(ev[l].probability, ev[r].probability) < .54
                or max(e.probability for e in ev[l+1:r]) > .62):
            continue
        s = Spot('party', p+1, q, moment(ev[l])//16+40, moment(ev[r])//16-40)
        if 450 <= s.stop-s.start <= 1220 and audible(track, pcm, s, .18):
            eligible.append(s)
    if len(eligible) != 1:
        return
    spot = eligible[0]
    key = x[spot.i-1:spot.j+2]
    if x.count(key) != 1:
        return
    present = sum(key in z for z in hearings(rec, pcm))
    if present < 4:
        return
    other = list(hearings(rec, mute(pcm, spot.start, spot.stop)))
    if sum(x[spot.j:spot.j+2] in v and key not in v for v in other) >= 4:
        return tag({}, spot, len(pcm)//32, present)


def review(rec,text,observed,trace):
    if (not observed or not hasattr(rec,'mandarin') or not hasattr(rec,'decode')
            or any(trace.get(k) for k in SKIP if k!='protected')
            or trace.get('reviewMs') or len(text)>100
            or not NORMAL.fullmatch(text) or LITERAL.search(text)):
        return
    track,pcm=observed.get('track'),observed.get('pcm')
    x=clean(text)
    if not 4<=len(x)<=64 or track is None or not pcm:
        return
    n=len(pcm)//32
    if not 800<=n<=15000:
        return
    locs=[s for s in spots(track,x,n) if audible(track,pcm,s,.82 if s.mode=='tail' else .37)]
    if not locs and not trace.get('protected'):
        marker = brief_opening(rec, track, pcm, x) or weak_party(rec, track, pcm, x)
        if marker:
            return {**trace, **marker}
    if len(locs)!=1:
        return
    s=locs[0]
    # A normal, well formed native draft may carry a text-only veto
    # (e.g. a date or a name). An inner conflict may still be played.
    # Respect all literal, glossary, attribution and manual review vetoes.
    if trace.get('protected') and s.mode!='inner':
        return
    peers=collect(rec,pcm,text,observed.get('packet'))
    if peers and x not in peers:
        hits=changed(rec,pcm,x,s,peers)
        if hits:
            return tag(trace,s,n,hits)


def title(editor,rec,pcm,text,listener,packet,trace):
    """Punctuation inserted by ASR can hide an ordinary spoken phrase.
    A suspected book title can only be flagged. No text is returned.
    """
    pattern=TITLE.fullmatch(text)
    if (not pattern or LITERAL.search(clean(text)) or SAID.search(text)
            or not hasattr(rec,'mandarin') or not hasattr(rec,'models')
            or not hasattr(rec,'decode') or not trace.get('protected')
            or not 1400<=len(pcm)//32<=8000):
        return
    pcm=bytes(pcm)
    track=listener(pcm) if listener is not None else editor.acoustic(rec.models,pcm)
    x=clean(text)
    i,j=len(pattern[1]),len(pattern[1])+len(pattern[2])
    path=dict(track.hypotheses(x)[2])
    if (not {i-2,i-1}<=path.keys() or sum(a in path for a in range(i,j))>(j-i)//2
            or j<len(x) and j not in path):
        return
    ev=track.events
    n=len(pcm)//32
    a=path[i-1]
    b=path.get(j,len(ev))
    if b-a-1<=j-i or sum(v.probability>.65 for v in ev[a+1:b])<2:
        return
    point=Spot('title',i,j,moment(ev[a])//16+100,moment(ev[b])//16 if b<len(ev) else n)
    if point.stop-point.start<560 or not audible(track,pcm,point,.58):
        return
    peers=collect(rec,pcm,text,packet)
    if not peers or peers[0]!=peers[1]:
        return
    term=prefix_suffix(peers[0],x,point)
    if not j-i<len(term)<=6 or not HAN.fullmatch(term) or term in x:
        return
    votes=sum(t==peers[0] for t in hearings(rec,pcm))
    if votes<5:
        return
    silent=mute(pcm,point.start,point.stop)
    if not any(term in clean(rec.mandarin(warp(silent,*v))) for v in PASSES[:3]):
        return tag(trace,point,n,votes)

