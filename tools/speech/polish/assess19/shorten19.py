"""Bounds on extra speech work in the default and deep listening paths.

No model or persistent transcript cache. Verification still evaluates the
old predicates on all crops if any edit or user-facing cue is reachable.
"""
import re
from statistics import median
from audio18 import NOISE,clean

LEXICAL = re.compile(r'[一二两三四五六七八九十百千万零0-9]|第|点钟|号楼|单位|数量|订单|排队|序号|号码|名额|'
                     r'孩子|女儿|男孩|女孩子|家庭|父母|妈妈|爸爸|家长|儿童|幼儿|婴儿|小孩|托儿|读音|发音|'
                     r'声母|韵母|拼音|说的是|给你|送给|要钱|付钱|联系|店名|名字|称呼|儿子|老人|娃娃|小朋友|同名')
ENDING = re.compile(r'边|面|里|点|会|块|个|儿|哪|这|那|玩|事|头|门|院|味|样|劲|人|零|孩|圈|空|花|根|片|段|线|手|摊|口|小|中|下|角|地|底|道|眼|车|瓶|心|壳|阵|趟|伴|座|脸|串|桌|盘|球|辈|天')


def rhotic_alone(t,text,units,i,p,j,q):
    """The one extra er in a colloquial suffix is not a multi-word gap.

    Route it to the existing six-phase 儿 validator. Keep the general path
    on lexical, number and boundary ambiguity or a second unaccounted sound.
    """
    if i+1!=j or p+2!=q or t.alphabet.names[t.events[p+1].phone]!='er':
        return False
    if not ENDING.fullmatch(units[i].value) or units[j].value in '女儿两二十百千万个岁块份位男女号码子科孙级顺歌童':
        return False
    around=text[max(0,units[i].start-4):units[j].end+4]
    around=re.sub('一(?=点|块|会|下|阵)','',around)
    if LEXICAL.search(around) or re.search('儿科|儿女|幼儿|数[量字]|大写|第二|二号|千万|不对|不是|没有|别[忘把]|第[几二]|儿子|唱歌|姓[氏名]',text):
        return False
    # The middle event must be isolated. Do not lose another weak multiword
    # discrepancy where the two main syllables were separately matched.
    return not any(g.missing>1 for g in t.hypotheses(text)[1])


def local_disagreement(rec,trace,clips,x,j,heard):
    """Every later decision requires fewer than four exact old joins."""
    from residual19 import contradiction
    from spot19 import dissent
    if len(clips)!=8 or len(set(clips))<7:
        return
    answers=[]
    left,right=x[max(j-2,0):j],x[j:j+2]
    if 0<j<len(x) and (len(left+right)<4 or x.count(left+right)>1):
        return
    aligned=sum(left+right in clean(z) for z in heard)==2
    for clip in clips:
        text=rec.decode(clip)
        answers.append(text)
        trace['windows']=trace.get('windows',0)+1
        n=len(answers)
        if n<4 or n==8:
            continue
        if contradiction(x,j,answers)>3:
            return
        if sum(not clean(z) or bool(NOISE.search(z)) for z in answers)>3:
            return
        if n==7 and aligned and not any(
                left and right and y.count(left)==y.count(right)==1
                and y.index(left)+len(left)<y.index(right) for y in map(clean,answers)):
            return
    signal=dissent(x,j,heard,answers)
    if signal:
        return answers,signal


def feasible(s,answers,known,whole,gain):
    """Substitute successes for every unobserved crop. All constraints
    below are necessary even in this best case (including both speeds)."""
    target=clean(s.result)
    wide=target[s.index-2:s.index+3]
    u=s.phrase
    longer=target[s.index-3:s.index+2] if s.index>=3 else wide
    if any(NOISE.search(z) for z in whole) or target.count(u)!=1:
        return False
    if any(NOISE.search(answers[k]) for k in known):
        return False
    possible=lambda i,word: i not in known or clean(answers[i]).count(word)==1
    broad=sum(possible(i,wide) for i in range(8))
    prefix=sum(clean(t).count(wide)==1 for t in whole)
    normal,slow=(sum(possible(i,u) for i in group) for group in (range(4),range(4,8)))
    left=sum(possible(i,longer) for i in range(8))
    if not broad:
        return False
    if median(gain)<1.5 and (min(gain)<.4 or normal+slow<5 or not prefix and normal+slow<6):
        return False
    return bool((prefix==2 and normal+slow>=1) or
                (prefix and normal+slow>=2 and broad>=2) or
                (normal+slow>=4 and broad>=3 and normal and slow) or
                (normal+slow>=6 and left>=5 and normal and slow))


def corners(rec,s,whole,gain,clips):
    answers=[None]*8
    known=set()
    for j in (0,4,1,5,2,6,3,7):
        if not feasible(s,answers,known,whole,gain):
            break
        known.add(j)
        answers[j]=rec.decode(clips[j])
    return answers,len(known)

def compression_reads(rec,windows,shift,word,phrase,stats):
    """Return None only if the existing gates can no longer be met."""
    count=links=0
    lines=[]
    for j,clip in enumerate(windows):
        text=clean(rec.decode(clip))
        lines.append(text)
        stats['windows']=stats.get('windows',0)+1
        left=len(windows)-j-1
        good=text.count(word)==1
        count+=int(good)
        links+=int(good and text.count(phrase)==1)
        if shift is None:
            if len(text)>95 or count+left<8 or links+left<4 or j==7 and not links:
                return
        elif not shift and word in text or shift and count+left<7:
            return
    return lines


def compatible(weak,editor,rec,track,text,pcm,p,peers):
    """Check the same mandatory acoustic thresholds before either full decode."""
    import numpy as np
    if not peers:
        clips=list(weak.audio_views(pcm))
        if len(clips)!=len(weak.PHASES):
            return
        peers=[track,*editor.shifted(rec.models,clips)]
    scores=weak.shifted_scores(peers,clean(text),p)
    if scores is None:
        return
    peaks=scores[:,0]
    if weak.audible(scores) or weak.MAYBE.fullmatch(p.word) and np.median(peaks)>=1.1 and min(peaks)>.60:
        return peers

def residual_reads(rec,clips,text,heard,trace):
    """A coherent stem across at least six crops vetoes any later inference."""
    x=clean(text)
    same=all(clean(z)==x for z in heard)
    views=[None]*len(clips)
    coherent=0
    for idx in sorted(range(len(clips)),key=lambda i:len(clips[i])):
        z=rec.decode(clips[idx])
        views[idx]=z
        trace['windows']=trace.get('windows',0)+1
        if same:
            v=clean(z)
            coherent+=int(len(v)>=3 and v in x)
            if coherent>=len(views)-2:return
    return views


def enough(left,views,kind,x,j):
    """Upper bound on votes. Always keep evaluating competing candidates."""
    import wings19 as w
    n=len(views)
    if n<4:
        # A fresh term could still appear in all unexamined left clips.
        # Otherwise, some observed clip would have to support the winner.
        if 4-n>=dict(head=4,end=2).get(kind,3):return True
        return any(list(w.proposals(x,j,views+[s]*(4-n),kind)) for s in views)
    right=x[j:j+2]
    for word,hits in w.proposals(x,j,views,kind):
        if kind=='head':
            if sum(right in v for v in views[4:])+12-n>=4:return True
            continue
        near=views[4:8]
        joined=views[8:]
        a=4-len(near)+sum(v.count(word+right)==1 for v in near)
        b=4-len(joined)+sum(v.count(left+word+right)==1 for v in joined)
        if kind=='end':
            if a>=1 and b>=1 and (len(near)<4 or word in near):return True
        elif a>=3 and b>=(1 if kind=='open' else 2) and a+hits+b>=8:
            return True
    return False


def wing_reads(rec,windows,trace,x,j,kind):
    import wings19 as w
    views=[]
    for _,clip in windows:
        views.append(w.compact(rec.decode(clip)))
        trace['windows']=trace.get('windows',0)+1
        if len(views)<12 and not enough(x[max(0,j-2):j],views,kind,x,j):
            return
    return w.supported(x,j,views,kind)


def can_win(votes,remaining,cutoff):
    return max(votes.values(),default=0)+remaining>=cutoff



