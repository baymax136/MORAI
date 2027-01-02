"""Corroborate missing high-impact speech without inserting it into the transcript."""
from dataclasses import dataclass
from difflib import SequenceMatcher
from collections import defaultdict
import re

from alignment19 import LATIN
from audio18 import HAN,NOISE
from listen19 import moment
from phase19 import PHASES,ORIGINAL

IMPORTANT=re.compile('不是|没有|不能|不要|并非|改成|错了|不对|没了|改为|别发|撤回|取消|作废|不|没|别|勿|否|一定|一定要|'
                     '必须|可能|不一定|(?:你|我|他|她|它|咱)们|他们俩|咱俩')
QUANTITY=re.compile('[零〇一二三四五六七八九十百千万亿两0-9]')
DIRECT=re.compile('不|没|别|勿|否|未')
PREFIX=re.compile('然后|本来|因为|还有|所以|之前|现在|当时')


@dataclass(frozen=True)
class Missing:
    start:int
    end:int
    probability:float
    view:int
    left:int
    right:int
    phones:tuple


def runs(track,text,ms,view=0):
    """Punctuation, numbers and language changes are anchors too.
    They are acceptable for a listen-back marker, never for a substitution.
    """
    units,_,matches=track.hypotheses(text)
    if len(matches)<4 or len(matches)<.60*len(units):
        return
    rate,pad,_=(ORIGINAL,*PHASES)[view]
    events=track.events
    def clock(k):
        return max(0,min(ms,round((moment(events[k])-pad)*rate/16)))
    extended=[(-1,-1),*matches,(len(units),len(events))]
    for (i,a),(j,b) in zip(extended,extended[1:]):
        if b-a<2 or b-a>9 or j-i>2:
            continue
        excess=events[a+1:b]
        if any(e.phone in (LATIN,-1) for e in excess):
            continue
        start=max(0,clock(a+1)-83,clock(a)+20 if a>=0 else 0)
        end=min(ms,clock(b-1)+111,clock(b)-15 if b<len(events) else ms)
        if end-start<50:
            continue
        yield Missing(start,end,min(e.probability for e in excess),view,i+1,j,
                      tuple(e.phone for e in excess))


def trigger(track,text,ms):
    if len(text)>192:
        return False
    for r in runs(track,text,ms):
        if r.left==r.right and (
            r.left==0 and r.start<300 and r.probability>.6 or
            len(r.phones)>=2 and r.probability>.60 or
            track.alphabet.names[r.phones[0]] in ('bu','mei','bie','wu','fou') and r.probability>.86):
            return True
    return False


def markers(tracks,text,ms,heard):
    if len(tracks)!=1+len(PHASES) or len(text)>192:
        return
    alphabet=tracks[0].alphabet
    units=alphabet.split(text)
    tokens=[u.value.casefold() for u in units]
    bank=defaultdict(list)
    for view,t in enumerate(tracks):
        for z in runs(t,text,ms,view):
            bank[z.left].append(z)
    if not bank:
        return
    readings=defaultdict(set)
    for view,s in enumerate(heard):
        if not s or len(s)>240 or NOISE.search(s):
            continue
        other=alphabet.split(s)
        nxt=[u.value.casefold() for u in other]
        for kind,i,j,a,b in SequenceMatcher(None,tokens,nxt,autojunk=False).get_opcodes():
            if kind!='insert' or i not in bank or not 1<=b-a<=6:
                continue
            length=min(i,a,2)
            end=min(len(tokens)-j,len(nxt)-b,2)
            if length+end<2 or tokens[i-length:i]!=nxt[a-length:a] or tokens[j:j+end]!=nxt[b:b+end]:
                continue
            word=''.join(nxt[a:b])
            key=IMPORTANT.fullmatch(word) or QUANTITY.fullmatch(word)
            if (not HAN.fullmatch(word) or not key and (i or not PREFIX.fullmatch(word))
                    or len(word)==1 and not DIRECT.fullmatch(word) and not QUANTITY.fullmatch(word)):
                continue
            readings[(i,word,key is not None)].add(view)
    options=[]
    for (i,word,important),support in readings.items():
        us=alphabet.split(word)
        n=len(us)
        matches=[z for z in bank[i] if z.right==i and len(z.phones)==n and
                 all(c in u.alternatives for c,u in zip(z.phones,us))]
        if not matches:
            continue
        peak=max(matches,key=lambda z:z.probability)
        # Repetition inside a word, hesitation or a new subject attributed to a
        # different utterance should not open a warning by itself.
        if n==1:
            if len(matches)<4 or peak.probability<.92 or len(support)<2:
                continue
        elif important:
            if len(matches)<2 or peak.probability<.62:
                continue
        elif not (peak.start<=80 and len(word)>=2 and peak.probability>.51
                  and any(t.view==0 and t.phones==peak.phones[-1:] and t.probability>.7 for t in bank[i])):
            continue
        if important and peak.end-peak.start<45*n:
            continue
        if not important:
            # The strongest clipped onset can be shorter than a syllable.
            # Show the union of alternate boundaries without restoring text.
            peak=max(matches,key=lambda z:z.end)
        options.append((int(important),len(matches),peak.probability,-peak.start,peak,len(support),word))
    if not options:
        return
    high,agree,_,_,part,support,cue=max(options,key=lambda x:x[:4])
    return dict(manual=1,important=high,listenFor=cue,leadingReview=1-high,agreement=support,acousticVotes=agree,
                multi=int(len(part.phones)>=2),reviewMs=[max(0,part.start-210),min(ms,part.end+220)])


LINK=re.compile('然后|那么|另外|因为|就是|比较|还是|所以|但是|其实|这个|那个|这里|现在|咱们|那|这|都|就|还有|也')
MODAL=re.compile('暂时|大约|大概|至多|不到|仅仅|除非|只要|才能|最好|应该|不行|仍然|不要|可以|一定要|如果|千万|尽量')
QUOTES=re.compile(r'[\dA-Za-z《》“”【】]')


def crossing(tracks,text,ms,heard):
    """A pronoun or a qualifier can be swallowed by the previous connective.
    A different turn or a replacement is not evidence of an insertion. Mark
    the timeline only if the boundary is shared on several acoustic paths.
    """
    if len(tracks)!=len(PHASES)+1 or not 7<=len(text)<=110 or QUOTES.search(text):
        return
    alphabet=tracks[0].alphabet
    u=alphabet.split(text)
    x=''.join(z.value for z in u)
    if not HAN.fullmatch(x):
        return
    candidates=defaultdict(set)
    for h,s in enumerate(heard):
        if not s or len(s)>130 or NOISE.search(s) or QUOTES.search(s):
            continue
        y=''.join(z.value for z in alphabet.split(s))
        for mode,i,j,a,b in SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
            if mode not in ('insert','replace') or not 2<=b-a<=4 or j-i>3:
                continue
            w=y[a:b]
            if not (IMPORTANT.fullmatch(w) or MODAL.fullmatch(w)):
                continue
            if i<2 or j>len(x)-2 or a<2 or b>len(y)-2:
                continue
            if y[a-2:a]!=x[i-2:i] or y[b:b+2]!=x[j:j+2] or j>i and not LINK.fullmatch(x[i:j]):
                continue
            candidates[i,j,w].add(h)
    for (i,j,w),views in candidates.items():
        h=i+len(w)
        word=x[:i]+w+x[j:]
        spans=[]
        supported=0
        matched=0
        retained=0
        unassigned=0
        for tr,(rate,pad,_) in zip(tracks,(ORIGINAL,*PHASES)):
            lookup=dict(tr.hypotheses(word)[2])
            source=dict(tr.hypotheses(text)[2])
            if j>i:
                retained+=int(i in source and tr.events[source[i]].probability>.65 and (i not in lookup or source[i]<lookup[i]))
            if (j>i and w.endswith('们') and len(w)==2 and j in source and source[j]>0 and
                    source[j]-1 not in source.values()):
                tail=tr.events[source[j]-1]
                if tail.phone in alphabet.mapping['们'] and tail.probability>.60:
                    unassigned+=1
            if i not in lookup or h-1 not in lookup or lookup[h-1]-lookup[i]!=len(w)-1:
                continue
            before=next((lookup[z] for z in (i-1,i-2) if z in lookup),None)
            after=next((lookup[z] for z in (h,h+1) if z in lookup),None)
            if before is None or after is None or after-before>len(w)+5:
                continue
            found=tr.events[lookup[i]:lookup[h-1]+1]
            if min(z.probability for z in found)<.28:
                continue
            matched+=1
            if sum(z.probability for z in found)>.67*len(w):
                supported+=1
            spans.append([round((moment(z)-pad)*rate/16) for z in found])
        plural=matched>=2 and retained>=2 and unassigned>=5
        if (matched>=3 or plural) and supported>=2 and (i==j or retained) and max(z[0] for z in spans)-min(z[0] for z in spans)<350:
            return dict(manual=1,important=1,listenFor=w,acousticVotes=matched,agreement=len(views),combined=1,multi=1,
                reviewMs=[max(0,min(z[0] for z in spans)-230),min(ms,max(z[-1] for z in spans)+225)])

