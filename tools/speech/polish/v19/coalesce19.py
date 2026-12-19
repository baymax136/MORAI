"""A short interjection can be the surviving syllable of a longer expression.

Nominate a review on *sound* only. Never infer a missing phrase from the
surrounding sentence. Require both whole-recording reads, different local
cuts, and time-aligned syllables from the auxiliary recognizer.
"""
from dataclasses import dataclass
import re
import numpy as np

from audio18 import clean, CRITICAL
from choices19 import choices, describe, TITLE
from quorum19 import (SCOPE, LIMIT, RISK, SENSITIVE, LITERAL, NOISE, OPEN, ENTITY,
                      PROTECTED, windows, VIEWS)
from phase19 import PHASES, ORIGINAL, audio_views
from listen19 import moment
from preference19 import predict, scores

PAUSE = re.compile('[啊哎哦呃诶呀哈呐哟唉]')
SENSITIVE_WORD = re.compile(
    '[不没非无勿否未别再可能该愿想买卖收发给得只才你我他她它您们谁岁今昨号点日万月年几钱元半最'
    '错闭开请停止拒绝禁止先后零〇一二三四五六七八九十两百千万亿]|同意|或者|准许|同样|而非|即使|建议|'
    '亲自|本人|唯一|总共|是否|还是|算了|另外|才能|只能|也许|从而|所以|大概|假设|最多|至少|一定|意外|取消')
SPOKEN = re.compile('人说|你说|他说|她说|他说过|轮到|回答|两位|对话|另一个|照念|工作证|证号|密码|账户|病例|门牌')


@dataclass(frozen=True)
class Area:
    a:int
    b:int
    center:int
    strong:bool


def regions(track, text):
    if (not OPEN.fullmatch(text) or any(p.search(text) for p in
            (SCOPE,NOISE,LITERAL,RISK,SENSITIVE,LIMIT,SPOKEN))):
        return
    x=clean(text)
    units,_,pairs=track.hypotheses(text)
    if not (8<=len(x)<=90 and len(units)==len(x) and len(pairs)>=.74*len(x)):
        return
    side=getattr(track,'simultaneous',None)
    if side is None:
        return
    for z,(i,p) in enumerate(pairs):
        for b,q in pairs[z+1:z+3]:
            a=i+1
            if not (b-a==1 and q-p==3 and 1<=i and b+1<len(x)):
                continue
            prev=x[a:b]
            if (not PAUSE.fullmatch(prev) or PROTECTED.search(x[a-1:b+1]) or
                    ENTITY.search(x[max(0,a-3):b+4])):
                continue
            ev=track.events[p:q+1]
            strength=max(v.probability for v in ev[1:-1])
            width=ev[-1].frame-ev[0].frame
            if (min(ev[0].probability,ev[-1].probability)<.54 or
                    np.max(side[max(0,ev[0].frame-2):ev[-1].frame+2,:2])>.45):
                continue
            if strength<.88 or min(v.probability for v in ev[1:-1])<.42 or width>17:
                continue
            yield Area(a,b,round((moment(ev[1])+moment(ev[-2]))/32),True)


def supported(track, claim, spot, plan):
    """The weak reading must be strictly worse at the actual disputed slot."""
    x, y, a,b,c = claim.x,claim.y,claim.a,claim.b,claim.c
    old, new = track.likelihood(x), track.likelihood(y)
    if old is None or new is None:
        return
    mapping = dict(track.hypotheses(y)[2])
    found = [mapping[j] for j in range(a,c) if j in mapping]
    strength = 0.
    risk = 0.
    full = 0
    if found:
        seq = track.events[found[0]:found[-1]+1]
        speed,pad,_ = plan
        mid = ((moment(seq[0])+moment(seq[-1]))*.5-pad)*speed/16.
        strength = min(v.probability for v in seq)
        side = getattr(track,'simultaneous',None)
        risk = float(np.max(side[max(seq[0].frame-2,0):seq[-1].frame+3,:2])) if side is not None else 1.
        if abs(spot.center-mid)>265 or len(found)!=len(seq):
            strength = 0.
        full=int(strength>=.36 and c-a==len(found))
    return round(float(new-old),4), full, round(strength,4), round(risk,4)


def compatible(z, spot):
    if ((z.a,z.b)!=(spot.a,spot.b) or z.votes!=2 or not 1<=len(z.prev)<len(z.word)<=4 or
            z.left+z.right<9 or min(z.left,z.right)<2 or z.confidence<.74 or
            SENSITIVE_WORD.search(z.word) or TITLE.search(z.word) or SCOPE.search(z.y)
            or CRITICAL.findall(z.x)!=CRITICAL.findall(z.y)):
        return False
    a,b,c=z.a,z.b,z.c
    if (z.x[a-1:b+1] in z.y or z.y[a-1:c+1] in z.x or z.x.count(z.x[a-1:b+1])!=1
            or z.y.count(z.y[a-1:c+1])!=1 or z.y[a-1]==z.y[a] or z.y[c]==z.y[c-1]):
        return False
    return True


def corroborate(z,local):
    new = z.y[z.a-1:z.c+1]
    long = z.y[z.a-2:z.c+2]
    old = z.x[z.a-1:z.b+1]
    hits = wide = conflicts = 0
    for text in local:
        x=clean(text)
        if old in x or NOISE.search(text) or x.count(new)>1 or len(x)>86:
            conflicts+=1
        else:
            hits+=int(new in x)
            wide+=int(long in x)
    return hits,wide,conflicts

FILLER = re.compile('[嗯呃哦唔哎诶啊呀]')
SPELLING = re.compile('[，, ]?')


def near_pause(track,text,heard):
    """Confirm only the missing end of a word. Never rewrite a filled pause.

    Two shifted readings may disagree over the spelling of a following
    hesitation. Align the hesitation as a wildcard at this position only.
    All other characters in both flanks must be exactly the same.
    """
    from choices19 import Choice
    from quorum19 import SLOT
    from difflib import SequenceMatcher
    if (len(heard)!=2 or any(not OPEN.fullmatch(s) for s in (text,*heard))
            or any(p.search(text) for p in (NOISE,LITERAL,SCOPE,SENSITIVE,LIMIT,SPOKEN,RISK))):
        return
    x=clean(text)
    if not 10<=len(x)<=90 or not FILLER.search(x):
        return
    units,_,pairs=track.hypotheses(text)
    if len(units)!=len(x) or len(pairs)<.76*len(x):
        return
    peers=list(map(clean,heard))
    mapping=dict(pairs)
    side=getattr(track,'simultaneous',None)
    if side is None or any(abs(len(y)-len(x))>max(4,len(x)/7) for y in peers):
        return
    for i in range(3,len(x)-3):
        if not FILLER.fullmatch(x[i]) or i-1 not in mapping:
            continue
        h=mapping[i-1]+1
        if h>=len(track.events) or i in mapping and mapping[i]<=h:
            continue
        anchor=track.events[h-1]
        event=track.events[h]
        if (min(anchor.probability,event.probability)<.68 or event.frame-anchor.frame>6 or
                np.max(side[max(event.frame-2,0):event.frame+3,:2])>.25):
            continue
        offset=units[i-1].end
        seam=text[offset:units[i].start]
        if (not SPELLING.fullmatch(seam) or PROTECTED.search(x[i-2:i+3]) or
                ENTITY.search(x[max(0,i-4):i+4])):
            continue
        hits=[]
        for y in peers:
            matches=[]
            for j in range(3,len(y)-3):
                if not FILLER.fullmatch(y[j]):
                    continue
                for length in (1,2,3):
                    a=j-length
                    if a<3 or y[a-3:a]!=x[i-3:i] or y[j+1:j+4]!=x[i+1:i+4]:
                        continue
                    word=y[a:j]
                    if (word[0]==x[i-1] or word[-1]==x[i+1] or SLOT.search(word) or
                            SENSITIVE_WORD.search(word) or FILLER.search(word)):
                        continue
                    left=right=0
                    while left<min(16,i,a) and x[i-1-left]==y[a-1-left]:
                        left+=1
                    while right<min(16,len(x)-i-1,len(y)-j-1) and x[i+1+right]==y[j+1+right]:
                        right+=1
                    matches.append((word,left,right+1,SequenceMatcher(None,x,y,autojunk=False).ratio()))
            if len(matches)==1:
                hits.append(matches[0])
        if len(hits)!=2 or hits[0][0]!=hits[1][0]:
            continue
        word=hits[0][0]
        final=x[:i]+word+x[i:]
        phones=track.alphabet.phones(word)
        if (not phones or phones[0]!=event.phone or len(final)>94 or
                CRITICAL.findall(x)!=CRITICAL.findall(final) or
                any(p.search(final) for p in (SCOPE,NOISE,RISK,SENSITIVE)) or
                track.alphabet.index.words.get(x[i-1]+word,0)<6 or
                x.count(x[i-2:i+2])!=1 or x[i-2:i]+word in x or
                re.search(r'(.{1,3})\1',final[i-2:i+len(word)+1])):
            continue
        out=text[:offset]+word+text[offset:]
        z=Choice(text,out,x,final,i,i,i+len(word),min(v[1] for v in hits),
                 min(v[2] for v in hits),2,max(v[3] for v in hits),int(bool(seam)))
        if z.left+z.right>=11 and z.confidence>=.78:
            yield Area(i,i,moment(event)//16,False),z


def heard_pause(z,reads):
    left,right=z.x[z.a-2:z.a],z.x[z.a+1:z.a+2]
    target=left+z.word
    # Require both sides of the slot, including a real following hesitation.
    def count(x,pattern):
        return sum(pattern+f+right in x for f in set(FILLER.findall(x)))
    hits=long=conflicts=0
    for text in reads:
        x=clean(text)
        if (NOISE.search(text) or SCOPE.search(text) or count(x,left)
                or x.count(target)>1 or len(x)>86):
            conflicts+=1
        elif count(x,target)==1:
            hits+=1
            long+=int(count(x,z.x[z.a-3:z.a]+z.word)==1)
    return hits,long,conflicts


def attach(z,reads):
    """Remove one comma only when the corrected phrase runs into the next
    word in both whole transcripts. A question mark stays in the draft.
    """
    from audio18 import GLYPH
    positions=[m.start() for m in GLYPH.finditer(z.text)]
    end=positions[z.b-1]+1
    if (z.boundary!=3 or z.text[end:positions[z.b]] not in ('，',',') or
            not all(z.word+z.y[z.c:z.c+2] in s for s in reads)):
        return
    return z.text[:positions[z.a]]+z.word+z.text[positions[z.b]:]


def verify(editor,track,text,spots,pcm,rec,heard,tracks):
    state=editor.heads.choice
    if state is None:
        return
    pool=list(near_pause(track,text,heard))
    if spots:
        pool.extend((s,z) for z in choices(text,heard) for s in spots
                    if s.strong and compatible(z,s)
                    and len(z.word)==2 and not FILLER.search(z.word))
    if len(pool)!=1:
        return
    seed,z=pool[0]
    missing=not z.prev
    out=z.out if missing else attach(z,heard)
    if not out or clean(out)!=z.y:
        return
    v=describe(editor,track,z)
    if v is None:
        return
    logits=predict(state,v[None])
    score=float(scores(logits)[0])
    risk=float(logits[:,0,0].max())
    if (score<(.52 if missing else .24) or risk>(.27 if missing else .47)
            or v[-1]<.11 or v[19]<.08):
        return
    if not tracks:
        clips=list(audio_views(pcm))
        if len(clips)!=len(PHASES):
            return
        tracks=[track,*editor.shifted(rec.models,clips)]
    if len(tracks)!=len(PHASES)+1:
        return
    evidence=[supported(t,z,seed,p) for t,p in zip(tracks,(ORIGINAL,*PHASES),strict=True)]
    if not all(evidence):
        return
    gains,full,strength,side=map(np.asarray,zip(*evidence))
    if (not np.isfinite(evidence).all() or max(side)>.28 or min(gains)<=0.
            or min(strength)<.44 or sum(strength>=.74)<4):
        return
    if missing:
        if sum(full)<6 or np.median(gains)<1.55:
            return
    elif sum(full)<3 or min(gains)<2.5 or np.median(gains)<4.5 or max(side)>.12:
        return
    crops=list(windows(pcm,seed.center))
    if len(crops)!=len(VIEWS) or len(set(crops))!=len(crops):
        return
    reads=[rec.decode(w) for w in crops]
    hits,wide,conflict=(heard_pause if missing else corroborate)(z,reads)
    if missing and (hits<3 or conflict):
        # A long pause can leave the entire right anchor outside the crop.
        # Also center the local decode between the two peaks. Keep the
        # acoustic ablation centered strictly on the new syllable.
        mapping=dict(track.hypotheses(text)[2])
        start=mapping[z.a-1]+1
        if (hits<2 or conflict>1 or start+1>=len(track.events)
                or np.median(gains)<5 or min(strength)<.78):
            return
        gap=moment(track.events[start+1])//16-seed.center
        if not 420<=gap<=1450:
            return
        clips=list(windows(pcm,seed.center+gap//2))
        if len(clips)!=4 or len(set(crops+clips))!=8:
            return
        h,w,c=heard_pause(z,[rec.decode(pair) for pair in clips])
        hits+=h
        wide+=w
        conflict+=c
        crops.extend(clips)
        if h<3 or hits<6 or wide<5 or conflict>1:
            return
    elif hits<3 or wide<3 or conflict>int(not missing):
        return
    a=max(0,seed.center-185)
    b=min(len(pcm)//32,seed.center+212)
    result=editor.attribution(rec.models,pcm,text,out,a,b,phases=True)
    if not result:
        return text,dict(incompleteCheck=1,windows=len(crops))
    if any(len(v)!=6 for v in result) or not np.isfinite(result).all():
        return
    wins,weak,_,near=result
    lift=float(np.median(np.subtract(wins,weak)))
    displaced=float(np.median(near))
    if (min(wins)<-2. or sum(t>0 for t in wins)<5 or lift<4.25 or displaced<1.5
            or (not missing and (np.median(wins)<.9 or displaced<3.))):
        return
    return out,dict(accepted=1,added=z.c-z.b,verifiedWord=1,acousticVotes=int(sum(full)),
                    rank=round(score,4),rankConfirmed=1,maskedDrop=round(lift,3),
                    shiftedMargin=round(displaced,3),localHits=hits,windows=len(crops),
                    pauseInsert=int(missing),compressedWord=int(not missing),
                    reviewMs=[max(0,a-75),min(len(pcm)//32,b+90)])


