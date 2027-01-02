"""Wave-dependent second opinion for *natural*, unmarked omissions.

Find a local stretch of voiced signal which is poorly explained by the
draft. No words are supplied to the decoder. Ordinary peer reads are
requested only after locating a region. A plausible ungrounded edit can
at most add a local playback marker. Quoted words, other speakers, names,
numbers, rights and denials must stay untouched.
"""
from dataclasses import dataclass
import re

import numpy as np

from audio18 import clean, review as reread, NOISE, LITERAL, signature
from listen19 import moment
from support19 import SENSITIVE, REPEATED
from weakword19 import STAKES
from linking19 import REDIRECT
from relisten19 import mute

HAN = re.compile(r'[一-鿿]+')
NORMAL = re.compile(r'[一-鿿，,。！？?!、 ]+')
DANGEROUS = re.compile(
    r'权限|确认|付款|账号|审批|授权|密码|必须|应该|药|禁止|同意|订阅|判决|出示|书名|表态|公章|'
    r'发布|数据删除|合同|依次|所有人|告诉他|报道|通知|责任|决定|指示|履行|旅行证|姓名|汇款|同名|'
    r'请问你是|接受|拒绝|宣布|绝对|签署|紧急|专家|原话|谣言|主张|代替|担保|赔偿|故障|'
    r'签字|签收|收货|你好我是|假如|更正|拿错|表示|一定要|(?:他|她|他们|她们|别人|有人)说|'
    r'[零〇两二三四五六七八九十百千万亿]|没|(?<![识区分性])别|莫|否|未|勿|哪位|谁|假设|如果|否则|不|得去|千万|必须')
PRONOUN = re.compile('我|你|他|她|您|咱|它|谁')
COLLECTIVE = re.compile(
    r'^(?:家长|老师|学生|同学|孩子|年轻人|普通人|群众|父母|大家|老百姓|大人|小朋友|老年人|年轻一代|现场|这边|这里)'
    r'(?:就|都|一般|其实|可能|基本|有时|经常|有时候|平时|也|还是|本身|是|一直|通常|在|每天)')
OPENING = re.compile(r'(?:你好|您好|大家好|各位好|喂你好|喂您好|请问|那个|然后)')
LINK = re.compile(r'然后|比如说?|就是|就是说|还有|那么|那个|这个|一些|什么的|这些|一些|一下|这种|大家|现在')
SKIP = ('accepted','presence','overlap','staleAudio','mismatch','silent','spellingReview',
        'incompleteCheck','hiddenSpeech','sameDraft','keepTerm','manual','important','protected',
        'gapReview','keepRestart','keepRecord','keepSpeaker','keepIdentity','keepLiteral')
PASSES = ((90,340),(103,220),(97,500),(100,360),(110,100),(85,200))


@dataclass(frozen=True)
class Region:
    first: int
    stop: int
    start: int
    end: int
    lead: int
    tail: int
    quality: float
    missing: tuple
    competing: float
    sound: tuple
    kind: str


def regions(track, text, pcm):
    """Require aligned neighbours before running any ASR alternatives."""
    x = clean(text)
    if not (4 <= len(x) <= 64 and HAN.fullmatch(x) and NORMAL.fullmatch(text)
            and 800 <= len(pcm)//32 <= 15000):
        return
    side = getattr(track, 'simultaneous', None)
    if side is None or not track.events:
        return
    units, _, path = track.hypotheses(text)
    n = len(units)
    quality = len(path)/len(x)
    if n != len(x) or quality < .62 or len(path) < 3:
        return
    events = track.events
    route = dict(path)
    ms = len(pcm)//32
    energy = None
    for (a, left), (b, right) in zip([(-1,-1),*path], [*path,(n,len(events))]):
        # In pure insertion mode a phonetic peak between adjacent matched
        # units is unexplained. A mismatched word is a different case.
        i, j = a+1, b
        mismatch = j-i
        if mismatch > 2 or right-left > 5:
            continue
        start = moment(events[left])//16 if left>=0 else 0
        stop = moment(events[right])//16 if b<n else ms
        dur = stop-start
        if not 350 <= dur <= 1320:
            continue
        gap = events[left+1:right]
        peak = max((v.probability for v in gap),default=0.)
        pins = [events[k].probability for k in (left,right) if 0<=k<len(events)]
        if not pins or min(pins) < .43:
            continue
        if not i and not j:
            if (1 not in route or route[1]!=right+1 or min(pins)<.70 or
                    dur<435 or quality<.78 or dur>1120):
                continue
            kind='prefix'
        elif i == j == n:
            if (n-2 not in route or route[n-2]!=left-1 or peak<.56 or
                    quality<.82 or dur>980):
                continue
            kind='suffix'
        elif mismatch:
            if (not 1 <= i < j < n or dur < 670 or dur>1100 or len(gap)>2 or
                    peak > .54 or min(pins)<.85 or quality<.68):
                continue
            kind='disputed'
        else:
            if (min(i,n-j)<2 or peak<.40 or dur<395 or min(pins)<.50
                    or quality<.72 or not 1<=len(gap)<=3):
                continue
            kind='inner'
        lo = start+(95 if i else 0)
        hi = stop-(105 if j<n else 0)
        if hi-lo < 150:
            continue
        z=side[max(0,lo//80-1):min(len(side),hi//80+2),:2]
        if not len(z) or not np.isfinite(z).all():
            continue
        competing = float(np.max(z))
        if kind=='prefix':
            if competing>.64 or (z.max(axis=1)>.5).sum()>2:
                continue
        elif competing>.32:
            continue
        if energy is None:
            samples=np.frombuffer(pcm,'<i2').astype(np.float32)
            frames=samples[:len(samples)//320*320].reshape(-1,320)
            energy=np.sqrt((frames*frames).mean(1))
            baseline=float(np.quantile(energy,.85))
            if baseline<20:
                return
        local=energy[(lo+10)//20:hi//20]
        if len(local)<6:
            continue
        low,mid,high=map(float,np.quantile(local,[.2,.5,.8])/baseline)
        if high<.26 or mid<.14:
            continue
        if kind=='prefix' and (mid < .55 or low < .34) and (not gap or peak<.45 or mid<.26):
            continue
        if kind=='suffix' and (mid<.30 or low<.14):
            continue
        if kind=='inner' and (mid<.20 or high<.35):
            continue
        yield Region(i,j,lo,hi,start,stop,quality,tuple(gap),competing,(low,mid,high),kind)


def warp(clip,speed,delay):
    # Mild rate and phase changes, no TTS or text prefix. Stay within
    # the decoder's 24-second limit even with the slowest rendition.
    from scipy.signal import resample_poly
    samples=np.frombuffer(clip,'<i2').astype('f')
    if speed!=100:
        samples=resample_poly(samples,100,speed)
    scale=min(2.,30000./max(1.,float(np.max(np.abs(samples)))))
    samples=samples*scale
    data=np.rint(samples).clip(-32768,32767).astype('<i2')
    return np.pad(data,(delay*16,2400)).tobytes()


def insertion(x, y, i):
    extra=len(y)-len(x)
    if not (1<=extra<=5 and x[:i]==y[:i] and x[i:]==y[i+extra:]):
        return
    word=y[i:i+extra]
    if (not HAN.fullmatch(word) or (len(word)>1 and len(set(word))==1)
            or x[:i].endswith(word) or x[i:].startswith(word)
            or word in x[max(0,i-4):i+4] or REPEATED.search(y)):
        return
    return word


def surface(track,text,pos,term,peers):
    """Reuse the input punctuation. Never convert an existing token."""
    x=clean(text)
    at=pos.first
    y=x[:at]+term+x[at:]
    supporting=[p for p in peers if clean(p)==y]
    if not supporting:
        return
    units=track.alphabet.split(text)
    if at==0:
        if text[:units[0].start] or not OPENING.fullmatch(term):
            return
        if any(not p.startswith((term+'，',term+',')) for p in supporting):
            return
        return term+'，'+text
    if at==len(x):
        point=units[-1].end
        if not all(x[-3:]+term in p for p in supporting):
            return
        return text[:point]+term+text[point:]
    a,b=units[at-1].end,units[at].start
    if text[a:b] not in ('','，',','):
        return
    choices=set()
    for p in {a,b}:
        shape=text[max(0,a-2):p]+term+text[p:b+2]
        if all(peer.count(shape)==1 for peer in supporting):
            choices.add(text[:p]+term+text[p:])
    if len(choices)==1:
        return choices.pop()


def segment(pos,pcm):
    left=max(0,pos.start-650)
    right=min(len(pcm)//32,pos.end+1045)
    if pos.kind=='inner':
        right=min(right,pos.end+730)
    return pcm[left*32:right*32]


def matches(x,pos,word,s):
    t=clean(s)
    l=x[max(0,pos.first-2):pos.first]
    r=x[pos.stop:pos.stop+2]
    if not l:
        return t.startswith(word+r)
    if not r:
        return t.endswith(l+word)
    return (l[-1:]+word+r[:1]) in t


def marked(pos,pcm,trace,**flags):
    return dict(trace,manual=1,review=1,detected=1,possibleMulti=1,gapReview=1,
                reviewMs=[max(0,pos.start-280),min(len(pcm)//32,pos.end+300)],
                voiceCheck=1,**flags)


def disputed(rec,x,pcm,pos):
    """Never replace a mismatched word. Time-only cue when two independent
    full and short reads hear a longer phrase between the same anchors.
    """
    if pos.kind!='disputed' or min(pos.first,len(x)-pos.stop)<2:
        return
    sample=segment(pos,pcm)
    evidence=None
    for rate,pad in (PASSES[1],PASSES[4]):
        out=clean(rec.mandarin(warp(pcm,rate,pad)))
        n=len(out)-len(x)+pos.stop-pos.first
        term=out[pos.first:pos.first+n]
        if (not 3<=n<=6 or not HAN.fullmatch(term) or term in x or
                x[:pos.first]+term+x[pos.stop:]!=out or evidence and evidence!=term):
            return
        heard=rec.mandarin(warp(sample,rate,pad))
        if not matches(x,pos,term,heard):
            return
        evidence=term
    silent=mute(pcm,pos.start,pos.end)
    if evidence and evidence not in clean(rec.mandarin(warp(silent,*PASSES[1]))):
        return True


def phone_test(track, region, term):
    if not region.missing:
        return region.kind=='prefix'
    codes=set(code for char in term for code in track.alphabet.mapping.get(char,()))
    best=max(region.missing,key=lambda v:v.probability)
    return best.phone in codes and best.probability>=.50


def directional(editor, rec, pcm, x, y, pos, single):
    """Paired likelihood under six clock shifts and displaced controls.

    Muting a span can degrade *every* transcript. Measure the change in
    preference between the same two strings on the same wave, and require
    a greater drop at the suspected gap than at either side on average.
    """
    values=editor.attribution(rec.models,pcm,x,y,pos.start,pos.end,phases=True)
    if (not values or len(values)!=4 or any(len(z)!=6 for z in values[:3])
            or any(not np.isfinite(np.asarray(z)).all() for z in values)):
        return
    gains,masked,absolute,control=map(np.asarray,values)
    effects=gains-masked
    if pos.kind=='prefix':
        if (np.median(gains)<1. or max(masked)>-8 or min(effects)<10. or
                np.median(effects)<14. or (gains>0).sum()<4 or
                (len(control) and np.median(control)<4.)):
            return
    elif single:
        if (len(control)!=6 or min(control)<4. or np.median(control)<7.
                or (gains>0).sum()<3 or max(masked)>-5.
                or min(effects)<5. or np.median(effects)<9.):
            return
    elif (len(control)!=6 or np.median(control)<9. or (control>6.).sum()<5
            or np.median(gains)<2. or (gains>0).sum()<4 or max(masked)>-9.
            or min(effects)<5. or np.median(effects)<13.):
        return
    return dict(phaseConfirm=int((gains>0).sum()), maskedDrop=round(float(np.median(effects)),3),
                phaseAnchored=len(control), specific=round(float(np.median(control)),3) if len(control) else 0.)


def supplementary(editor,rec,track,state,pcm,x,word,pos,lexical=False):
    """Phonetic evidence independent of text probability and word order."""
    from phase19 import audio_views
    from voicelist19 import WORDS
    views=state.get('views')
    if not views:
        clips=list(audio_views(pcm))
        if len(clips)!=5:
            return
        views=[track,*editor.shifted(rec.models,clips)]
    if len(views)!=6:
        return
    k=pos.first
    y=x[:k]+word+x[k:]
    yes=second=both=0
    deltas=[]
    for alt in views:
        _,_,matches0=alt.hypotheses(y)
        match=dict(matches0)
        trust=[alt.events[match[p]].probability if p in match else 0. for p in range(k,k+len(word))]
        yes+=int(max(trust)>=.52)
        second+=int(min(trust)>=.36)
        both+=int(max(trust)>=.78)
        a,b=alt.likelihood(x),alt.likelihood(y)
        if a is None or b is None:
            return
        deltas.append(b-a)
    if not np.isfinite(deltas).all():
        return
    if lexical:
        if yes<4 or both<2 or min(deltas)<-.1 or np.median(deltas)<.42:
            return
    elif len(word)==1:
        if yes<6 or min(deltas)<.30 or np.median(deltas)<.7:
            return
    elif pos.kind=='prefix':
        if yes<1 or np.median(deltas)<-6 or pos.quality<.95 or min(pos.sound)<.50:
            return
    elif yes<5 or both<3 or np.median(deltas)<-1. or sum(d>0 for d in deltas)<2:
        return
    if word in WORDS:
        # A cached CTC posterior from an older profiler lacks word scores.
        # Get them from this wave, never from an external token vocabulary.
        if any(getattr(v,'voicing',None) is None for v in views):
            base=editor.acoustic(rec.models,pcm)
            if not np.array_equal(track.logp,base.logp):
                raise ValueError('Inconsistent acoustic posterior')
            views=[base,*views[1:]]
        if any(getattr(v,'voicing',None) is None for v in views):
            return
        from phase19 import ORIGINAL,PHASES
        votes=[]
        for view,(rate,pad,_) in zip(views,(ORIGINAL,*PHASES),strict=True):
            frames=np.arange(len(view.logp))
            ms=((frames//13)*1000+80*(frames%13)-pad/16)*rate
            section=view.voicing[(ms>=pos.start-60)&(ms<=pos.end+60),WORDS.index(word)]
            if not len(section):
                return
            votes.append(float(max(section)))
        if not np.isfinite(votes).all() or sum(s>=.8 for s in votes)<4:
            return
    return dict(phoneSupport=yes,fullPhoneSupport=second,
                phoneGain=round(float(np.median(deltas)),3))


DUAL_USE = re.compile(
    '^[一二三四五六七八九十百千万亿零几各多没别不无否非可以定须将要会想来去上了的地得中个很比较与和'
    '或跟等是份第为做还也都就总在把过说对好您哪怎这那它他她您你我咱谁们从又才给也只下时到让用每有则着见外内性子]$')


def broken_word(editor,text,x,at,word,pos):
    """Check for a damaged common compound, never expand an intact noun.

    The letter hidden in the proposal and the two neighbours masked in
    the original vs. repaired text must independently favour the repair.
    A pronunciation alone is never allowed to select an open word.
    """
    from guardrail19 import joined,local_score,prefix_evidence,suffix_evidence
    from textguard19 import named
    import literalspan19
    if (len(word)!=1 or not 2<=at<=len(x)-2 or DUAL_USE.fullmatch(word)
            or len(pos.missing)!=1 or pos.missing[0].probability<.86 or pos.quality<.91
            or pos.competing>.055 or pos.sound[1]<.39 or pos.sound[0]<.14
            or word in literalspan19.SURNAMES or named(x,at-1)
            or DANGEROUS.search(x[max(0,at-10):at+10]+word)):
        return False
    y=x[:at]+word+x[at:]
    idx=editor.index
    if (joined(idx,x,at) or joined(idx,y,at)<10 or prefix_evidence(idx,x,at)>=4
            or suffix_evidence(idx,x,at)<6 or idx.words.get(x[at-1]+word,0)<9):
        return False
    # Do not move a source boundary (such as a pause between two nouns).
    window=x[at-2:at+2]
    if text.count(window)!=1:
        return False
    scores=local_score(editor,x,at,word)
    if not scores:
        return False
    a,b,c,d=scores
    if (a>-5.5 or c<-.4 or d<-.55 or c-a<5.5 or d-b<1. or c+d-a-b<8.):
        return False
    encoder=editor.semantic.load()
    ids=encoder.encode(y)
    code=ids[at+1]
    if code<5:
        return False
    ids[at+1]=4
    row=encoder.predict([ids])[0][at].astype(np.float64)
    prob=float(row[code]-np.logaddexp.reduce(row))
    return int(np.argmax(row))==code and prob>-.65


def check_phrase(editor,rec,track,text,pcm,state,info,pos,views,word):
    x=clean(text)
    at=pos.first
    y=x[:at]+word+x[at:]
    peers=sum(clean(v)==y for v in views)
    if (not peers or not phone_test(track,pos,word) or any(NOISE.search(v) for v in views)
            or any(clean(v) not in (x,y) for v in views) or word in x
            or pos.quality<.82 or pos.kind=='suffix' or re.search(r'(.)\1\1',y)):
        return
    accepted_word=False
    collective=False
    lexical=False
    if pos.kind=='prefix':
        if (not OPENING.fullmatch(word) or not re.match('^(?:你好|您好|大家好|各位好|喂|请问)',word)
                or pos.end<310 or pos.end>940 or len(x)>32):
            return
        accepted_word=True
    elif len(word)==1:
        # A single disputed syllable may only extend a confirmed function
        # word. Never insert an isolated digit, pronoun, name, or negation.
        if pos.competing>.12 or pos.quality<.94:
            return
        accepted_word=(peers==2 and word=='于' and x[at-1] in '对关属基至处鉴'
                       and x[at] not in '于的了啊呢吧嘛和就是')
        if not accepted_word and peers==2 and word not in '于个':
            lexical=accepted_word=broken_word(editor,text,x,at,word,pos)
        if not accepted_word and not (word=='个' and x[at-1] in '这那' and x[at] not in '人个'):
            return
    elif LINK.fullmatch(word):
        accepted_word=peers==2 and pos.quality>=.90 and pos.competing<.12
    elif word in ('我们','咱们','你们','他们'):
        collective=bool(word in ('我们','咱们') and peers==2 and pos.quality>=.96
                and pos.competing<.07 and pos.sound[0]>.48 and pos.sound[1]>.68
                and x[at-1] in '嗯啊呃呀哎' and COLLECTIVE.match(x[at:])
                and not PRONOUN.search(x))
        accepted_word=collective
    else:
        return
    # An unrelated ordinal in a different clause is never editable, and
    # cannot disqualify a verified common compound far from that ordinal.
    safe=re.sub('第[一二三四五六七八九十]个','第个',text) if lexical else text
    if (pos.kind=='inner' and pos.competing>.15 or DANGEROUS.search(safe)
            or any(z.search(text) for z in (STAKES,SENSITIVE,REDIRECT,LITERAL))):
        return
    placed=surface(track,text,pos,word,views)
    if not placed or clean(placed)!=y:
        return
    # The six renders are correlated. They can veto a candidate but
    # cannot authorize it without phonetic and local masking evidence.
    # A function-word ending with a full phone peak on every shift
    # admits an even full-wave split only with unanimous short readings.
    extension=bool(len(word)==1 and accepted_word and peers==2 and pos.quality==1.
                   and pos.competing<.044 and pos.sound[0]>.4
                   and len(pos.missing)==1 and pos.missing[0].probability>=.82)
    needed=3 if extension else 5
    full=[]
    for rate,pad in PASSES:
        line=clean(rec.mandarin(warp(pcm,rate,pad)))
        if line not in (x,y):
            return
        full.append(line==y)
        if full.count(False)>len(PASSES)-needed:
            return
    if sum(full)<needed:
        return
    clip=segment(pos,pcm)
    local=sum(matches(x,pos,word,rec.mandarin(warp(clip,r,d))) for r,d in PASSES)
    if local<(6 if extension or lexical else 4 if pos.kind=='prefix' else 1):
        return
    muted=mute(pcm,pos.start,pos.end)
    silences=6 if extension or lexical else 3
    for rate,pad in PASSES[:silences]:
        silent=clean(rec.mandarin(warp(muted,rate,pad)))
        if word in silent or silent!=x and (extension or lexical or pos.kind=='prefix' or not silent or
                not silent.endswith(x[at:]) or not silent.startswith(x[:max(0,at-1)])):
            return
    phones=supplementary(editor,rec,track,state,pcm,x,word,pos,lexical=lexical)
    if not phones or extension and (phones['phoneSupport']!=6 or phones['phoneGain']<1.8):
        return
    proof=directional(editor,rec,pcm,x,y,pos,len(word)==1)
    if not proof or lexical and (proof['phaseConfirm']<6 or proof['maskedDrop']<9.5
            or proof['specific']<8.5):
        return
    evidence=dict(voiceCheck=1, agreement=peers, position=at, variantVotes=sum(full),
                  localVotes=local, silentVotes=silences, **phones, **proof)
    if not accepted_word:
        return text,marked(pos,pcm,info,**{k:v for k,v in evidence.items() if k!='voiceCheck'})
    if collective:
        # An initial "wo" alone is not enough evidence for a plural.
        # Verify the ending in the local window and against shorter readings.
        if not group_proof(editor,rec,pcm,x,word,pos):
            return text,marked(pos,pcm,info)
    return placed,dict(review=1,detected=1,possibleMulti=int(len(word)>=2),
                       multi=int(len(word)>=2),accepted=1,added=len(word),
                       reviewMs=[pos.start,pos.end],**evidence)


def review(editor, recognizer, text, observed, info):
    current=(text,info)
    if (not isinstance(text,str) or not observed or not hasattr(recognizer,'mandarin')
            or any(info.get(k) for k in SKIP) or info.get('reviewMs') or len(text)>100
            or REPEATED.search(clean(text)) or LITERAL.search(text)):
        return current
    track,pcm=observed.get('track'),observed.get('pcm')
    if track is None or not pcm:
        return current
    all_regions=list(regions(track,text,pcm))
    if not 1<=len(all_regions)<=3:
        return current
    x=clean(text)
    # A paired replay can have a precomputed packet. Never inspect it
    # before the same acoustic trigger would fire in a live request.
    packet=observed.get('packet') or reread(recognizer,pcm,initial=text)
    if packet['id']!=signature(pcm) or packet['heard'][0]!=text:
        return current
    observed['packet']=packet
    peers=packet['heard'][1:]
    proposals=[]
    for pos in all_regions:
        if pos.kind=='disputed':
            continue
        candidates={insertion(x,clean(s),pos.first) for s in peers}
        candidates.discard(None)
        if len(candidates)==1:
            proposals.append((pos,candidates.pop()))
    if len(proposals)==1:
        pos, word=proposals[0]
        change=check_phrase(editor,recognizer,track,text,pcm,observed,info,pos,peers,word)
        if change:
            return change
    if not proposals and len(all_regions)==1 and all_regions[0].kind=='disputed':
        pos=all_regions[0]
        if not any(z.search(text) for z in (SENSITIVE,REDIRECT)) and disputed(recognizer,x,pcm,pos):
            return text,marked(pos,pcm,info,uncertainWord=1)
    return current


def group_proof(editor,rec,pcm,x,word,pos):
    """Compare the proposed plural with deletion, singular, fillers and
    competing people. A single weak initial phone can only trigger review.
    """
    at=pos.first
    alternatives=list(dict.fromkeys([word,'',word[0],word[1],'啊','嗯','呃','我','你','你们','他们','那个']))
    options=[x[:at]+w+x[at:]for w in alternatives]
    observations=[]
    for speed,pad in PASSES:
        value=editor.margin(rec.models,warp(pcm,speed,pad),options)
        if value is None or not np.isfinite(value):
            return False
        observations.append(float(value))
    return sum(s>1. for s in observations)>=4 and np.median(observations)>2.


