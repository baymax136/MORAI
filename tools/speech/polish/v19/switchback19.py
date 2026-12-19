"""Preserve spoken language when a bilingual dictation was rendered in translation."""
from collections import defaultdict
from difflib import SequenceMatcher
import re

from alignment19 import LATIN,align
from audio18 import clean,LITERAL,HAN,NAME_AFTER,NAME_BEFORE
from support19 import SENSITIVE

BLOCK=re.compile(r'[零〇二三四五六七八九十百千万亿两]|一(?!起|样|点儿|会|直|些|般)|'
                 r'明天|昨天|今天|下周|本周|上午|下午|通知|取消|拒绝|授权|申请|许可|同意|禁止|登录|'
                 r'改成|改为|发送|寄到|交给|给我打|购买|约定|加密|网址|代码|翻译|小[李张刘陈王赵孙钱周胡马]|'
                 r'\b(?:buy|call|send|pay|delete|transfer|code|pin|one|two|three|four|five|six|seven|eight|nine|ten)\b',re.I)
NEG=re.compile(r'\b(?:no|not|never|without|cannot|nothing|none|neither|nor)\b|n[’\x27]t\b',re.I)
ZHNEG=re.compile(r'[非否没勿别未]|不(?!错|过)')
VALID=re.compile(r"[a-zA-Z一-鿿\s，。？！、；：,.?!:;’'\-]+")


def literal(text):
    return LITERAL.search(re.sub(r"(?<=[A-Za-z])['’](?=[A-Za-z])","",text))


LINKS=frozenset('whether if what and or so then now because but while when how well okay actually'.split())


def surrounded(track,text,*,boundary=False):
    """A short English connective, a Mandarin phrase and a long intact English tail."""
    words=track.alphabet.split(text)
    if (not 6<=len(words)<=54 or words[0].value.lower() not in LINKS or
            any(w.phone!=LATIN or w.number for w in words)):
        return
    seq=track.phones
    if not seq or seq[0]!=LATIN or seq[-1]!=LATIN:
        return
    a=next((i for i,z in enumerate(seq) if z!=LATIN),len(seq))
    b=next((i for i,z in enumerate(seq) if z==LATIN and i>a),len(seq))
    if not (1<=a<=2 and 5<=b-a<=20 and len(seq)-b>=3 and
            all(z==LATIN for z in seq[b:]) and len(words)>len(seq)-b+1):
        return
    segment=track.events[a:b]
    # A consonant at an English word boundary can receive a weak Mandarin
    # label. That ambiguity can only trigger a corroborated reread.
    if boundary:
        if (a!=1 or b-a<7 or segment[0].probability>=.63 or
                segment[0].probability+.10>=segment[1].probability or
                len(seq)-b<5 or len(words)<10):
            return
        a+=1
        segment=segment[1:]
    if (min(z.probability for z in segment)<.63 or
            sum(z.probability for z in segment)<len(segment)*.89):
        return
    return a,b


def interior(track,text,observed,*,boundary=False):
    bounds=surrounded(track,text,boundary=boundary)
    if not bounds or len(observed)<5:
        return
    a,b=bounds
    alpha=track.alphabet
    units=alpha.split(text)
    first=units[0].value.lower()
    if not all(s and s.strip() and s.lower().split()[0]==first for s in observed[:2]):
        return
    words=[z.value.lower() for z in units]
    votes=defaultdict(set)
    for j,s in enumerate(observed):
        if not s or not VALID.fullmatch(s):
            continue
        parts=alpha.split(s)
        k=next((i for i,z in enumerate(parts) if z.phone==LATIN),len(parts))
        begin=k-(b-a)
        if not (0<=begin<=4 and k+3<=len(parts) and
                all(z.phone==LATIN for z in parts[k:])):
            continue
        # An ASR language hint may itself have translated the connective.
        # Preserve the word from three free decodes and the surplus EN frames.
        cut=len(words)-(len(parts)-k)
        tail=words[cut:]
        spread=abs(len(tail)-(len(track.events)-b))
        if (cut<3 or spread>max(1,len(tail)*.4 if boundary else 1) or
                tail!=[z.value.lower() for z in parts[k:]]):
            continue
        part=s[parts[begin].start:parts[k-1].end]
        if (not HAN.fullmatch(part) or not all(ev.phone in u.alternatives for ev,u in
                zip(track.events[a:b],parts[begin:k],strict=True))):
            continue
        raw=text[units[1].start:units[cut-1].end]
        if (BLOCK.search(part) or BLOCK.search(raw) or NAME_AFTER.search(part) or
                NAME_BEFORE.search(part) or SENSITIVE.search(part) or re.search('[A-Z]',raw)):
            continue
        polar=re.sub(r'([一-鿿]{1,2})不\1',r'\1',part) if first in ('whether','if') else part
        if NEG.search(raw) or ZHNEG.search(polar):
            continue
        votes[(cut,part)].add(j)
    winners=[key for key,views in votes.items() if len(views)>=2]
    if len(winners)!=1:
        return
    cut,part=winners[0]
    y=text[:units[1].start]+part+text[units[cut-1].end:]
    lo,hi=track.likelihood(text),track.likelihood(y)
    if lo is None or hi is None or hi-lo<max(18.,3.4*len(part)):
        return
    from support19 import time_span
    return y,dict(spokenLanguage=1,speechIsland=1,spokenCharacters=len(part),
                  reviewMs=time_span(track,a,b),agreement=len(votes[winners[0]]),ctcGain=round(hi-lo,3))


def trigger(track,text):
    if (not 6<=len(text)<=260 or not VALID.fullmatch(text) or literal(text)
            or SENSITIVE.search(text)):
        return False
    if surrounded(track,text) or surrounded(track,text,boundary=True):
        return True
    if BLOCK.search(text):
        return False
    seq=track.alphabet.phones(text)
    n=seq.count(LATIN)
    m=track.phones.count(LATIN)
    surplus=len(track.phones)-m-len(seq)+n
    return n>=3 and m>=2 and surplus>=3 and n>=m+1


def local(track,raw,candidate):
    if (not candidate or not VALID.fullmatch(candidate) or len(candidate)>260 or
            literal(candidate) or SENSITIVE.search(candidate) or BLOCK.search(candidate)):
        return
    alpha=track.alphabet
    original=alpha.split(raw)
    revised=alpha.split(candidate)
    if not revised or len(revised)>130:
        return
    pairs,_=align(revised,track.events)
    mapping=dict(pairs)
    left=[x.value.lower() for x in original]
    right=[x.value.lower() for x in revised]
    op=SequenceMatcher(None,left,right,autojunk=False).get_opcodes()
    shared=sum(int(e.phone==LATIN) for m,i,j,k,l in op if m=='equal' for e in original[i:j])
    if shared<2:
        return
    for m,i,j,k,l in op:
        if m!='replace' or j-i<2 or not 3<=l-k<=42 or i==0 and j==len(original):
            continue
        if any(e.phone!=LATIN for e in original[i:j]):
            continue
        if any(e.phone in (-1,LATIN) for e in revised[k:l]):
            continue
        if k not in mapping or l-1 not in mapping:
            continue
        x,y=mapping[k],mapping[l-1]
        span=track.events[x:y+1]
        if abs(len(span)-(l-k))>1 or any(e.phone==LATIN for e in span):
            continue
        if (k==0 and x>0 or l==len(revised) and y+1!=len(track.events)):
            continue
        # Constrain script changes to a contiguous Mandarin island with aligned edges.
        hits=[track.events[mapping[z]] for z in range(k,l) if z in mapping]
        if len(hits)<l-k-int(l-k>=9):
            continue
        confidence=sum(e.probability for e in hits)/len(hits)
        if confidence<.74 or min(e.probability for e in hits)<.32:
            continue
        start,end=original[i].start,original[j-1].end
        repl=candidate[revised[k].start:revised[l-1].end]
        word=clean(repl)
        if (not HAN.fullmatch(word) or re.search('[。？！?!：；:;.]',repl)
                or NAME_BEFORE.search(word) or NAME_AFTER.search(word) or
                bool(NEG.search(raw[start:end]))!=bool(ZHNEG.search(word))):
            continue
        if re.search(r'(?:^|[^A-Za-z])(?:[A-Z]{2,}|[A-Za-z]*[a-z][A-Z][a-zA-Z]*)\b',raw[start:end]):
            continue
        yield (start,end,word),repl,confidence


def corroborate(track,text,observed,other_tracks):
    if not surrounded(track,text,boundary=True) or len(other_tracks)!=5:
        return
    choice=interior(track,text,observed,boundary=True)
    if not choice:
        return
    value,stats=choice
    parts=track.alphabet.split(value)
    island=[u for u in parts if u.phone!=LATIN]
    if (not island or len(island)<6 or len(parts)-len(island)<6 or
            stats['ctcGain']<4*len(island)):
        return
    # Match the entire phrase, including repeated syllables. Require actual
    # speech frames on both sides so an onset cannot swallow the first word.
    tail=[u.value.lower() for u in parts[1+len(island):]]
    if (len(tail)<5 or any([w.value.lower() for w in track.alphabet.split(s)][-len(tail):]!=tail
                           for s in observed[:2])):
        return
    matches=strict=0
    for t in other_tracks:
        events=t.events
        for start in (1,2):
            stop=start+len(island)
            if (stop+4>len(events) or events[0].phone!=LATIN or events[stop].phone!=LATIN or
                    sum(e.phone!=LATIN for e in events[stop:])>1):
                continue
            # Require the intact foreign-language suffix verbatim from the
            # text decoders. One weak label later in that unedited material
            # cannot justify removing an otherwise complete middle phrase.
            exact=all(e.phone==LATIN for e in events[:start]+events[stop:])
            if start==2 and events[1].phone!=LATIN and events[1].probability>=.5:
                continue
            span=events[start:stop]
            if (sum(e.probability for e in span)>=.84*len(span) and
                    all(e.phone in u.alternatives and e.probability>=.48 for e,u in zip(span,island))):
                matches+=1
                strict+=int(exact)
                break
    if matches>=2 and strict:
        return value,dict(stats,boundaryConfirmed=1,acousticVotes=matches)


def correct(track,text,observed):
    if not trigger(track,text):
        return text,{}
    interior_result=interior(track,text,observed)
    if interior_result:
        return interior_result
    if BLOCK.search(text):
        return text,{}
    pool=defaultdict(dict)
    for j,heard in enumerate(observed):
        if heard and heard!=text:
            for key,repl,score in local(track,text,heard):
                pool[key][j]=(repl,score)
    proposals=[]
    for (a,b,word),votes in pool.items():
        if len(votes)<2:
            continue
        phrase,confidence=max(votes.values(),key=lambda v:v[1])
        if len(word)<=4 and (confidence<.83 or len(votes)<3):
            continue
        if any(len(others)>=len(votes) for (i,j,w),others in pool.items()
               if (a,b,word)!=(i,j,w) and i<b and a<j):
            continue
        proposals.append((a,b,phrase,len(votes),confidence))
    if not proposals:
        return text,{}
    out=text
    n=0
    right=len(text)
    for a,b,new,votes,confidence in sorted(proposals,reverse=True):
        if b>right:
            continue
        before=track.likelihood(out)
        suffix=out[b:]
        if suffix[:1] in ('.','!','?',',') and not suffix[1:].lstrip()[:1].isascii():
            suffix=suffix[0].translate(str.maketrans('!?,.','！？，。'))+suffix[1:]
        elif suffix in ('.','!','?',','):
            suffix=suffix.translate(str.maketrans('!?,.','！？，。'))
        revised=out[:a]+new+suffix
        after=track.likelihood(revised)
        if after is None or before is None:
            continue
        length=len(clean(new))
        if after-before<max(11.,2.75*length):
            continue
        n+=length
        out=revised
        right=a
    if out==text:
        return text,{}
    return out,dict(spokenLanguage=1,spokenCharacters=n,
                    ctcGain=round(track.likelihood(out)-track.likelihood(text),3))
