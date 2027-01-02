"""Locate a doubtful ending for replay. Never supply an inferred word."""
import re
import unicodedata
import numpy as np

from audio18 import clean, LITERAL

NUMBER=re.compile(r'[0-9]|[零〇一二三四五六七八九十百千万亿两]{2}')
PARTICLE=re.compile('[吧啊嗯呃哦呢呀哎啦吗么嘛哟哈唉对好是行嘿儿]$')


def clock(frame):
    # Every complete ASR second contributes thirteen listener frames.
    seconds,within=divmod(frame,13)
    return seconds*1000+within*80


def evidence(track,text,pcm):
    overlap=getattr(track,'simultaneous',None)
    if (not isinstance(overlap,np.ndarray) or overlap.ndim!=2 or overlap.shape[1]<2
            or len(track.events)<4 or len(pcm)<640):
        return
    events=track.events[-4:]
    units=track.alphabet.split(text)
    if not 5<=len(units)<=75 or units[-1].phone==events[-1].phone:
        return
    last=events[-1].frame
    tail=len(track.logp)-last-1
    cut=max(0,events[0].frame-2)
    if not 0<=tail<=18 or cut>=len(overlap):
        return
    collision=float(overlap[cut:,:2].max())
    strength=float(np.exp(track.logp[cut:,units[-1].phone].max()))
    if not (collision<.5 and strength<.4):
        return
    if tail<6:
        if (len(units)<8 or collision>.3 or strength>=.1 or events[0].probability<=.6
                or max(e.probability for e in events[1:])>=.7
                or sum(u.phone!=e.phone for u,e in zip(units[-3:],events[1:]))<2):
            return
        kind='weak'
    else:
        if np.exp(track.logp[last+1:last+15,1:].max())<.10:
            return
        kind='voice'
    # Require an active speech level, plus ongoing speech after the last
    # aligned phone for an omission beyond the right boundary.
    windows=np.frombuffer(pcm,dtype='<i2',count=len(pcm)//640*320).reshape(-1,320)
    db=20*np.log10(1+windows.astype(np.float32).std(axis=1))
    level=np.percentile(db,80)
    if level<36:
        return
    offset=clock(last)//20
    if kind=='voice' and (np.count_nonzero(db[offset+7:]>=max(33.,level-16))<10 or
                          np.count_nonzero(db[offset+8:]>=level-8)<6):
        return
    return kind


def normalized(s):
    return re.sub(r'[\W_]+','',unicodedata.normalize('NFKC',s).casefold())


def diverge(heard,kind):
    words=[normalized(v) for v in heard]
    x,*others=words
    if any(len(v)<4 or NUMBER.search(v)for v in words) or PARTICLE.search(x):
        return False
    if len({v[-4:] for v in words})!=3 or len({v[-3:] for v in words})<2:
        return False
    if any(v[-3:]==x[-3:] or v[-3:] in x[-6:-1] or v.endswith(x[-2:]+'儿') for v in others):
        return False
    return not (any if kind=='voice' else all)(x[-2:] in v[-6:] for v in others)


def review(recognizer,text,observations,info):
    from audio19 import review as reread, valid, validate_packet
    pcm=observations.get('pcm')
    track=observations.get('track')
    # A general text-editor veto still forbids changes. Independently allow
    # a position alone for playback, after both native literal filters.
    if (not isinstance(pcm,bytes) or track is None or not valid(text) or LITERAL.search(text) or
            any(info.get(k)for k in ('accepted','manual','staleAudio','reviewMs',
                                     'overlap','presence','incompleteCheck','important','hiddenSpeech'))):
        return
    x=clean(text)
    if (not re.fullmatch('[一-鿿A-Za-z]{5,88}',x) or PARTICLE.search(x)
            or NUMBER.search(normalized(text))):
        return
    kind=evidence(track,text,pcm)
    if not kind:
        return
    packet=observations.get('packet')
    if packet is None:
        if not callable(getattr(recognizer,'decode',None)):
            return
        packet=reread(recognizer,pcm,initial=text)
    if (not validate_packet(packet,pcm) or packet['heard'][0]!=text or
            not diverge(packet['heard'],kind)):
        return
    stop=len(pcm)//32
    start=max(0,stop-2300,min(clock(track.events[-4].frame)-240,stop-1150))
    return dict(info,detected=1,possibleMulti=1,manual=1,review=1,reviewMs=[start,stop],
                uncertainSpan='end',unsteadyEnding=1)
