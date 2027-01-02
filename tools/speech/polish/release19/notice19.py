"""Mark uncertainty at its original time, without suggesting alternative words.

Only use already requested readings and the same utterance's acoustic
posteriors. A punctuation difference alone can never create a review.
"""
from difflib import SequenceMatcher
import re
from audio18 import clean
from retakecheck19 import BARRIERS, NOISE, LITERAL
from listen19 import moment
from decide import RevisionFilter

QUESTIONS = re.compile(r'(?P<verb>应|可|能|行|对|好|敢|算|是|用|要|想|该|会|得|懂|肯|去|来|做|接|收|让|看|吃|走|认|买|开|帮|值|怕|知|需|愿)不(?P=verb)|有没有')
ENDING = re.compile(r'^[一-鿿]{1,6}$')
PARTICLES = re.compile(r'[儿呢哦吧啊呀啦嘛嗯呃哎哟哈噢哪唉么了的哩喽]+$')
NUMBER = re.compile(r'[\d零〇壹贰一二三四五六七八九十百千万亿]')
DEICTIC = re.compile(r'(?:那|这)(?:一|个|些|位|种|条|件|张|类|本|套|家|次|段|种|所|台)')
LOCKS = BARRIERS+('manual','reviewMs','speakerConflict','crowded','crossTalk','keepHistory',
                  'keepOriginalSpan','keepIdentity','keepContrast','keepCritical','timeMarked','keepCompeting')
EXACT = re.compile(r'口令|密码|原文|原样|原字|照着念|逐字|别改|不要改|禁止改|校验码|确认码|验证码|原封|念两遍|请保留')


def anchor(x,y):
    """Local edits with identical anchors. The rest of the clip can vary."""
    for k,a,b,c,d in SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
        if k=='equal' or b-a>4 or d-c<=b-a or not 2<=d-c<=6:
            continue
        if a<3 or len(x)-b<2 or y[c-3:c]!=x[a-3:a] or y[d:d+2]!=x[b:b+2]:
            continue
        piece=y[c:d]
        if not ENDING.fullmatch(piece) or NUMBER.search(piece):
            continue
        if x.count(x[a-3:b+2])==1 and y.count(y[c-3:d+2])==1:
            yield a,b,piece


def location(track,text,a,b,n):
    """Translate normalized character positions without splitting ASCII runs."""
    x=clean(text)
    u,_,path=track.hypotheses(text)
    if len(path)<max(4,.52*len(u)):
        return
    events=track.events
    if not events or getattr(track,'simultaneous',None) is None:
        return
    def at(offset):
        if offset==len(x):
            return len(u)
        return next((i for i,t in enumerate(u) if len(clean(text[:t.start]))==offset),-1)
    i,j=at(a),at(b)
    if not 2<=i<=j<=len(u):
        return
    left=[(m,p)for m,p in path if i-3<=m<i and events[p].probability>=.35]
    right=[(m,p)for m,p in path if j<=m<=j+2 and events[p].probability>=.35]
    if not left or (j<len(u) and not right):
        return
    l,h=left[-1]
    r,t=right[0] if right else (len(u),len(events))
    lo=events[h].frame
    hi=events[t].frame if t<len(events) else len(track.logp)-1
    if hi-lo<3 or hi-lo>26 or float(track.simultaneous[lo:hi+1,:2].max())>.20:
        return
    peaks=events[h+1:t]
    if len(peaks)<r-l or not any(e.probability>=.40 for e in peaks):
        return
    begin=moment(events[h])//16
    end=moment(events[t])//16 if t<len(events) else n
    if not 200<=end-begin<=2100:
        return
    return max(0,begin-240),min(end+240,n),peaks


def polarity(x,y):
    for m in QUESTIONS.finditer(y):
        word=m[0]
        a,b=m.span()
        if a<2 or len(y)-b<2:
            continue
        frame=y[a-2:a]+word[0]+y[b:b+2]
        if x.count(frame)!=1 or y.count(y[a-2:b+2])!=1 or word in x:
            continue
        j=x.index(frame)+2
        yield j,j+1,word



def weak_run(track,text,x,y,z,n):
    """A missing part of a phrase can flatten several syllable peaks.

    Require clear anchors outside a short, poorly aligned interval and an
    independently decoded, longer phrase at exactly the same position.
    Neither spelling is safe enough to be suggested to the user.
    """
    units,_,path=track.hypotheses(text)
    if not 7<=len(x)<=65 or len(units)!=len(x) or len(path)<len(x)*.5:
        return
    events=track.events
    for a,b,word in set(anchor(x,y))|set(anchor(x,z)):
        if (b-a>2 or len(word)<2 or len(word)>4 or not DEICTIC.fullmatch(word)
                or word in x or (a<b and x[a:b] in word)):
            continue
        left=next(((j,p)for j,p in reversed(path) if j<a),None)
        right=next(((j,p)for j,p in path if j>=b),None)
        if not left or not right:
            continue
        l,h=left
        r,t=right
        if not 3<=r-l-1<=6 or not 3<=t-h-1<=7 or min(events[h].probability,events[t].probability)<.62:
            continue
        if any(l<i<r for i,q in path) or any(v.number for v in units[l:r+1]):
            continue
        before=moment(events[h])//16
        after=moment(events[t])//16
        if (not 660<=after-before<=1950 or track.simultaneous[events[h].frame:events[t].frame+1,:2].max()>.17):
            continue
        yield 'missingNoun',(max(0,before-210),min(n,after+235),events[h+1:t])


def short_begin(track,text,x,y,z,n):
    """Mark a questionable opening without merging two speakers."""
    if not 5<=len(x)<=18 or not 1050<=n<=5400 or not ENDING.fullmatch(x[:3]):
        return
    # A short disputed command and no stable reading of the lead-in.
    if (not (x[1:] in (y,z) or x[2:] in (y,z)) or NUMBER.search(x)
            or any(len(v)<3 for v in (y,z))):
        return
    units,_,path=track.hypotheses(text)
    events=track.events
    if len(units)!=len(x) or not path or len(path)<max(4,len(x)*.65):
        return
    a,h=path[0]
    if not 1<=a<=2 or not 2<=h-a<=5 or h+2>=len(events):
        return
    if events[h].probability<.70 or events[h+1].probability<.65 or events[h+2].probability<.6:
        return
    end=moment(events[h])//16
    if not 640<=end<=1800:
        return
    if len({e.phone for e in events[:h]if e.probability>.27})<3:
        return
    yield 'unclearStart',(0,min(n,end+340),events[:h])


def notices(track,pcm,text,scripts):
    x=clean(text)
    y,z=map(clean,scripts)
    n=len(pcm)//32
    if (not 5<=len(x)<=120 or not y or not z or min(len(y),len(z))<.73*len(x)
            or not 650<=n<=18000 or x==y==z):
        return
    if getattr(track,'simultaneous',None) is None:
        return
    yield from weak_run(track,text,x,y,z,n)
    yield from short_begin(track,text,x,y,z,n)
    questions=set(polarity(x,y))|set(polarity(x,z))
    for a,b,word in questions:
        if (not any(q in v and word in clean(v) for q in '?？' for v in scripts)
                and not (word in y and word in z)):
            continue
        spot=location(track,text,a,b,n)
        if spot:
            yield 'polarity',spot
    if len(x)>=7:
        for width in (1,2):
            a=len(x)-width
            root=x[:a]
            s=x[a:]
            if (not ENDING.fullmatch(s) or NUMBER.search(s) or PARTICLES.fullmatch(s)
                    or not all(v.startswith(root) and len(v)>len(x) and ENDING.fullmatch(v[a:]) for v in (y,z))):
                continue
            tails={PARTICLES.sub('',v[a:]) for v in (y,z)}
            if not all(len(t)>width and not NUMBER.search(t) for t in tails):
                continue
            spot=location(track,text,a,len(x),n)
            if not spot:
                continue
            last=spot[2][-1]
            if last.probability<.68 or last.phone in track.alphabet.mapping.get(s[-1],()):
                continue
            if not any(last.phone in track.alphabet.mapping.get(t[-1],()) for t in tails):
                continue
            yield 'end',spot
            break
    first,second=set(anchor(x,y)),set(anchor(x,z))
    for a,b,word in first&second:
        if a!=b or len(word)<2 or PARTICLES.fullmatch(word) or word in x:
            continue
        spot=location(track,text,a,b,n)
        if not spot:
            continue
        if sum(any(e.phone in track.alphabet.mapping.get(ch,())
                                     and e.probability>=.5 for e in spot[2]) for ch in word)<2:
            continue
        yield 'insert',spot


def alert(text,value,state,info):
    if (not state or not info.get('review') or not info.get('possibleMulti')
            or any(info.get(k) for k in LOCKS) or clean(text)!=clean(value)
            or any(v and 'fallback' in k.lower() for k,v in info.items())
            or any(p.search(text) for p in (NOISE,LITERAL,EXACT)) or RevisionFilter.literal(text)):
        return
    pcm=state.get('pcm')
    track=state.get('track')
    packet=state.get('packet')
    from audio19 import validate_packet
    if (not pcm or not track or not packet or not validate_packet(packet,pcm) or packet['heard'][0]!=text):
        return
    options=list(notices(track,pcm,text,packet['heard'][1:]))
    if len(options)!=1:
        return
    kind,(lo,hi,_)=options[0]
    prev={k:v for k,v in info.items() if k not in ('suggestion','listenFor','excerpt','isolateMs')}
    return dict(prev,detected=1,manual=1,review=1,gapReview=1,reviewMs=[lo,hi],
                acousticConflict=1,uncertainSpan=kind,polarityCheck=int(kind=='polarity'))
