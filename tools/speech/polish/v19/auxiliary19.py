"""Optional, separate listen-back fragments. Not used for editing the transcript."""
import re
from audio18 import clean,NOISE
from listen19 import waveform
from presence19 import SENSITIVE,NEGATIVE,permitted,near_original
from alignment19 import LATIN

VIEWS=((0,0,1.,1.,5120),(310,260,1.25,.962,6160),
       (105,120,.85,1.025,7120),(570,680,1.45,1.,4500))


def probes(render,raw,lo,hi):
    for i,(l,r,sharp,speed,pad) in enumerate(VIEWS):
        part=raw[max(0,lo-l)*32:(hi+r)*32]
        for slot,source in enumerate(render(part,sharp)):
            clip=waveform(source,speed,pad)
            if clip is not None:
                yield i,slot,clip


def grams(text,k=3):
    return {text[i:i+k] for i in range(len(text)-k+1)}


def alignments(tracks):
    return [[(e.phone,round(e.probability,4),e.frame) for e in tr.events] for tr in tracks]


FRAGILE=re.compile(r'^(?:个|的|着|们|了|所|么|些|果|时候|嗯|啊|呃)|'
                   r'(?:的|着|最|个|那|这|所|之|嗯|啊|呃|如果|要是|但是|因为|其实是|或者|就会|可以|然后|还是|就是)$|'
                   r'^(.)\1|(.{2,4})\2|(?:什么|几时|死亡|杀|死|伤亡|害人|失踪|好像|或许|也许|确定|同意|允许|拒绝|愿意|答应|地址|住在|姓|名叫|小[一-鿿]说)')


def allowed(t,*,question=False):
    return bool(permitted(t,short_question=question) and not FRAGILE.search(t)
                and (len(t)>4 or t[-1] in '吗嘛呢'))


def supported(path,ph,veto,minimum=1):
    end=count=0
    for k in range(len(path)-len(ph)+1):
        if k<end:
            continue
        sub=path[k:k+len(ph)]
        if tuple(z[0] for z in sub)!=ph:
            continue
        strength=[z[1] for z in sub]
        around=path[max(0,k-2):k+len(ph)+2]
        if any(tok in veto and conf>.40 for tok,conf,_ in around):
            continue
        if (min(strength)>=.33 and sum(strength)>=.76*len(ph) and
                all(b[2]-a[2]<=7 for a,b in zip(sub,sub[1:]))):
            count+=1
            if count>=minimum:
                return True
            end=k+len(ph)
    return False


def caption(alpha,text,outputs,paths):
    """Short, literal quotations only. No word stitching between windows.

    A source changes position between views. Count at most one vote per
    crop, irrespective of which anonymous channel contains the fragment.
    """
    if (len(outputs)!=2*len(VIEWS) or len(outputs)!=len(paths) or SENSITIVE.search(text)
            or any(not isinstance(z,str) or len(z)>110 for z in outputs)):
        return
    ref=clean(text)
    original=grams(ref)
    if len(original)<2:
        return
    candidates={}
    valid=[]
    for i,line in enumerate(outputs):
        y=clean(line)
        valid.append(not (NOISE.search(line) or SENSITIVE.search(line) or NEGATIVE.search(line)))
        for k in range(4,min(len(y),14)+1):
            for j in range(len(y)-k+1):
                t=y[j:j+k]
                if t not in ref:
                    candidates.setdefault(t,set()).add(i)
    veto={alpha.codes[t] for t in ('bu','mei','bie','fou') if t in alpha.codes}
    offers=[]
    for t,ids in candidates.items():
        views={i//2 for i in ids}
        question=len(t)==4
        if len(views)<3 or not all(valid[i] for i in ids) or not allowed(t,question=question):
            continue
        # The two masks sum to the mixture and may bleed. Reject exact
        # sibling leakage, then count only contiguous, single-slot readings.
        if any(i^1 in ids for i in ids) or sum(t in outputs[i] for i in ids)<3:
            continue
        if near_original(t,ref,(outputs[i]for i in ids)):
            continue
        extra=len(grams(t)-original)
        repeated=not question and extra<max(3,.72*(len(t)-2))
        if extra<2:
            continue
        # For a short question require identical word edges and the
        # question mark in every view, with no prefix removed.
        if question and (len(views)<4 or any(not re.match(t+r'[？?]',outputs[i]) for i in ids)):
            continue
        if repeated:
            if len(t)<6 or len(views)<4:
                continue
            twice={i for i in ids if re.search(r'(?:^|[，。？！,;；!? ])'+t+r'[，。；,; ]+'+t,outputs[i])}
            if len({i//2 for i in twice})<4:
                continue
        # An arbitrary interior n-gram may cut a word in two. Require
        # punctuation or a real clause end across different crops.
        closes={i//2 for i in ids if re.search(t+r'(?=[，。？！,;；!? ]|$)',outputs[i])}
        # Never chop off a modal or an adjacent part of a word. At
        # least one intact utterance must start at this exact left edge.
        opens={i//2 for i in ids if re.search(r'(?:^|[，。？！,;；!? ])'+t,outputs[i])}
        if not opens or len(closes)<2 or not opens&closes:
            continue
        ph=alpha.phones(t)
        if len(t)!=len(ph) or LATIN in ph or -1 in ph:
            continue
        votes={i//2 for i in ids if supported(paths[i],ph,veto)}
        # Corroborate both occurrences at disjoint positions. A single
        # phonetic match to a near-copy of the main speaker is ambiguous.
        if repeated and (len(votes)<4 or
                len({i//2 for i in twice if supported(paths[i],ph,veto,minimum=2)})<2):
            continue
        if len(votes)>=3 or len(votes)>=2 and len(closes)>=3 and len(t)>=6:
            offers.append((len(t)+2*len(views)+len(votes)+len(closes),t,len(views),len(votes)))
    if not offers:
        return
    score,phrase,n,m=max(offers)
    if any(k>=score-1 and s not in phrase and phrase not in s for k,s,*_ in offers):
        return
    details=dict(excerpt=phrase,separatedViews=n,separatedPhones=m)
    if len(phrase)==4:
        details['questionViews']=n
    return details


def attach(editor,recognizer,raw,text,mark,region,full,terms):
    if not (region and mark.get('manual') and not mark.get('accepted') and
            getattr(getattr(editor,'heads',None),'separate',None) is not None):
        return
    left,right=mark['reviewMs']
    lo,hi=region.focus(len(raw)//32)
    if not (560<=hi-lo<=7000 and lo<right and left<hi and
            left-180<=region.peak<=right+180):
        return
    mark['isolateMs']=[lo,hi]
    if (not full or terms or mark.get('excerpt') or SENSITIVE.search(text)
            or not (mark.get('presence') or mark.get('hiddenSpeech'))):
        return
    clips=[c for _,_,c in probes(editor.separate,raw,lo,hi)]
    if len(clips)!=2*len(VIEWS):
        return
    outputs=[recognizer.decode(c) for c in clips]
    mark['windows']=mark.get('windows',0)+len(clips)
    mark['separationViews']=len(clips)
    paths=editor.shifted(recognizer.models,clips)
    extra=caption(paths[0].alphabet,text,outputs,alignments(paths))
    if extra:
        mark.update(extra)

