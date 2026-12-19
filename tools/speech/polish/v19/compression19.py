"""Retest a possible short linking phrase at the original location.

Use pitch-preserving time stretching only by the residual phone. Retain
the exact surrounding text even if the rest of a reread is different.
"""
import re
import numpy as np
from audio18 import clean,CRITICAL,NOISE
from choices19 import OPEN,RISK,TITLE
from qualifier19 import stretch
from listen19 import waveform
from tempo19 import balance
from quorum19 import SCOPE
from linking19 import REDIRECT
from support19 import SENSITIVE

LINK=re.compile('比如|例如|然后|还有|也是|就是|这些|这样|一些')
GUARD=re.compile('叫做|金额|负责|签字|表态|代表|命令|要求|禁止|用量|药|中毒|毒性|剂量|同意|指令|'
                 '是否|相反|被告|假设|批准|医生|立刻|赶紧|如果|之前说|我更正|刚才说|说错|不要|授权|确认')
# Left/right context length (ms), stretch, synthesis hop, rate and the fraction
# of the anchor-to-anchor interval to slow down. No prompt is ever supplied.
PLANS=((760,870,.58,178,1.,1.),(1330,1460,.71,248,.926,1.),
       (2050,1130,.62,150,1.012,.82),(1320,2160,.54,270,.975,.8),
       (780,930,.54,160,1.,.64),(1400,1260,.59,240,1.026,.55),
       (1720,1720,.55,210,.948,.48),(2110,960,.66,208,.975,.69),
       (680,920,.57,168,.955,.70),(1550,1700,.58,220,1.,.88),
       (1950,2220,.75,160,.94,.6),(2870,2930,.68,270,1.019,.83))


def focus_views(pcm,l,r,peak):
    n=len(pcm)//32
    signal=np.frombuffer(pcm,'<i2')
    center=.6*max(l+75,min(r-75,peak))+.2*(r+l)
    for j,(left,right,rate,hop,speed,d)in enumerate(PLANS):
        a=max(0,l-left)
        b=min(n,r+right)
        clip=signal[a*16:b*16]
        if j%2:
            clip=balance(clip)
        begin=round(center-.5*d*(r-l))
        end=round(center+.5*d*(r-l))
        if j>=8:
            x=clip.astype('f')
            offset=np.arange(len(x))/16+a
            window=np.clip((offset-begin+50)/50,0.,1.)*np.clip((end+50-offset)/50,0.,1.)
            clip=np.clip(x+1.2*x*window,-32768,32767).astype('<i2')
        y=stretch(clip,begin-a,end-a,rate,hop)
        if y is not None:
            out=waveform(y,speed,1810+j*290)
            if out:
                yield out


def eligible(track,text,p,other):
    if (p.score<1.20 or not LINK.fullmatch(p.word) or p.before!=p.after
            or not 220<=p.right-p.left<=480 or not OPEN.fullmatch(text)
            or any(v.search(text)for v in (GUARD,SENSITIVE,RISK,SCOPE,REDIRECT,TITLE,NOISE))):
        return
    x=clean(text)
    j=p.index
    y=text[:p.before]+p.word+text[p.before:]
    if (not 4<=j<=len(x)-4 or any(p.word in clean(s)for s in (text,*other))
            or CRITICAL.findall(y)!=CRITICAL.findall(text) or clean(y)!=x[:j]+p.word+x[j:]
            or x[j-1]in '不只除别未莫' or re.search(r'(.{2,4})\1',clean(y)[max(0,j-4):j+6])):
        return
    left,right=x[j-2:j],x[j:j+2]
    if x.count(left+right)!=1 or x.count(x[j-1:j+1])!=1:
        return
    # The greedy path has an extra syllable at this position and it must
    # belong to this very word. A jump between two distant anchors is unsafe.
    path=dict(track.hypotheses(text)[2])
    lo,hi=path.get(j-1),path.get(j)
    if lo is None or hi is None or hi!=lo+2:
        return
    ev=track.events[lo+1]
    if ev.probability<.50 or ev.phone not in track.alphabet.phones(p.word):
        return
    return y,left+p.word+right


def localized(word,phrase,heard):
    if len(heard)!=12 or any(len(s)>95 for s in heard):
        return []
    present=[i for i,s in enumerate(heard) if s.count(word)==1]
    joined=[i for i in present if heard[i].count(phrase)==1]
    if (len(present)>=8 and len(joined)>=4 and
            len({i//4 for i in joined})>=2 and any(i<8 for i in joined)):
        return joined[:6]
    return []


def accepted(records):
    if len(records)<4 or any(len(row)!=8 for row in records):
        return False
    arr=np.asarray(records,dtype='d')
    if not np.isfinite(arr).all():
        return False
    margin,original,masked,lateral1,lateral2,a,b,order=arr.T
    return bool(min(margin)>.15 and np.median(margin)>3. and (margin>2.).sum()>=3
                and min(original)>0 and max(masked)<-1. and min(original-masked)>3.
                and min(lateral1)>.10 and min(lateral2)>.10
                and min(lateral1-masked)>2. and min(lateral2-masked)>2.
                and min(a)>.075 and min(b)>.17 and np.any((order==1)&(a>.30)&(b>.30)))


def attribution(tap,sets,joined,heard,phrase,p):
    from alignment19 import Track
    # Only the validated first-pass join is tested. A nearby word or
    # situation where the two sounds cannot be resolved must abstain.
    import torch
    with torch.inference_mode():
        results=[]
        phones=tap.alphabet.phones(p.word)
        for i in joined:
            text=heard[i]
            j=text.find(phrase)+2
            variants=list(dict.fromkeys([p.word,'',*p.word,'不','没有','会','就','只','是','在','呃']))
            options=[text[:j]+s+text[j+2:]for s in variants]
            if any(len(tap.scorer.tokenizer.encode(s))>175 for s in options):
                return
            frames=tap.extract.batch([q[i]for q in sets])
            post=tap.net(frames[0][None]).log_softmax(-1)[0].cpu().numpy()
            tr=Track(tap.alphabet,post)
            match=dict(tr.hypotheses(text)[2])
            if j-1 not in match or j+2 not in match:
                return
            lo,hi=tr.events[match[j-1]].frame,tr.events[match[j+2]].frame
            if not 3<=hi-lo<=18:
                return
            probs=np.exp(post[lo+1:hi][:,phones])
            start,end=probs.argmax(0)
            a,b=probs.max(0)
            all_text=tap.scorer.evaluate([frames[0]]*len(options),options)
            paired=tap.scorer.evaluate([u for u in frames for _ in range(2)],options[:2]*4)
            gains=[v-u for v,u in zip(paired[::2],paired[1::2])]
            results.append([all_text[0]-max(all_text[1:]),*gains,a,b,int(start<end)])
        return accepted(results)


def check(editor,rec,pcm,text,track,p,other,stats):
    from voicelist19 import WORDS
    possible=eligible(track,text,p,other)
    if not possible:
        return
    out,phrase=possible
    l,r=p.left,p.right
    lo,hi=l+20,r-20
    span=hi-lo
    if lo-span<0 or hi+span>=len(pcm)//32:
        return
    frames=np.arange(len(track.logp))
    times=frames//13*1000+frames%13*80
    ids=np.flatnonzero((times>l)&(times<r))
    if not len(ids):
        return
    peak=int(times[ids[track.voicing[ids,WORDS.index(p.word)].argmax()]])
    from relisten19 import mute
    sets=[]
    for shift in (None,0,-span,span):
        raw=pcm if shift is None else mute(pcm,lo+shift,hi+shift)
        views=list(focus_views(raw,l,r,peak))
        if len(views)!=12 or len(set(views))!=12:
            return
        sets.append(views)
        lines=[clean(rec.decode(w))for w in views]
        stats['windows']=stats.get('windows',0)+len(lines)
        if shift is None:
            heard=lines
            joined=localized(p.word,phrase,heard)
            if not joined:
                return
        elif not shift and any(p.word in s for s in lines):
            return
        elif shift and sum(s.count(p.word)==1 for s in lines)<7:
            return
    proof=editor.fragment(rec.models,sets,joined,heard,phrase,p)
    if proof:
        return out,dict(weakWord=1,tempoPatch=1,localizedTempo=1,detected=1,possibleMulti=1,
                        multi=1,review=1,reviewMs=[max(0,l-85),r+130],
                        position=p.index,joinedVotes=len(joined),accepted=1,added=2)

