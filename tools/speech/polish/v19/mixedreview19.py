"""Detect possible reduced Mandarin syllables inside code-switched speech.

Use the original mixed-language decode for timing. The detector keeps all
token positions and all posterior arrays. Only the alignment coordinates
are projected onto Han characters. Never check a slot next to the removed
characters. A small change of local frame duration may expose an alternate
reading. Such readings are *not* transcripts. They can only locate a
replay interval, and are never passed to a text editor or to the caller.
"""
from dataclasses import replace
import re

from audio18 import LITERAL,NOISE
from clockwave19 import milliseconds,paths

WORD=re.compile('[A-Za-z]+')
HAN=re.compile('[一-鿿]')
VALID=re.compile('[一-鿿A-Za-z，。！？、；：,.?!:;\\- ]{14,140}')
SKIP=re.compile('密钥|电话|姓名|口令|登录|验证码|逐字|保留|原样|照写|用词|念法|名字|翻译|引用|念出|台词|拼读|密码|金额|药品|代号|没有声音|听不清|音效|音乐|静音|正在播放|开头加|最后加')
COUNT=re.compile('[零〇一二三四五六七八九十两百千万亿壹贰叁肆伍陆柒捌玖拾]')
DEFER=('manual','accepted','reviewMs','staleAudio','silent','incompleteCheck','keepTerm',
       'overlap','multipleSpeakers','presence','important','hiddenSpeech','protectedWord',
       'verbatim','keepRecord','sameDraft','mismatch','spellingReview','isolatedSpeech')


def candidate(text):
    if not isinstance(text,str) or not WORD.search(text) or not VALID.fullmatch(text):return False
    if SKIP.search(text) or LITERAL.search(text):return False
    words=WORD.findall(text)
    if len(words)>4 or max(map(len,words))>13 or sum(map(len,words))>22:return False
    n=len(HAN.findall(text))
    return 14<=n<=96 and n>sum(map(len,words))


def location_ok(text,letters,p):
    if not 2<=p<=len(letters)-2:return False
    lo,hi=letters[p-1],letters[p]
    region=text[max(0,lo-5):hi+6]
    if WORD.search(region) or NOISE.search(region):return False
    if re.search('[。！？!?；;]',text[lo:hi]):return False
    if COUNT.search(text[max(0,lo-1):hi+2]):return False
    return True


def durations(frames,n):
    # Two local origins and two context sizes. No text, prefix or speech
    # prompt is given to this decoder. No other recording may supply frames.
    from torch import cat
    from torch.nn.functional import interpolate
    x=frames[:,-1,:]
    for center in (n-3,n):
        for reach in (6,8):
            for left,right,k,kind in ((-2,1,4,'linear'),(-3,2,10,'nearest'),(-2,2,7,'nearest'),(-1,3,7,'linear')):
                lo,hi=max(0,center-reach),min(len(x),center+reach+1)
                a,b=center+left,center+right
                z=x[a:b].T.unsqueeze(0).float()
                warped=interpolate(z,size=k,mode=kind).squeeze(0).T.to(x.dtype)
                yield cat([x[lo:a],warped,x[b:hi]],dim=0)[:,None,:]


def hearings(tap,frames,scene,p,n):
    from microasr19 import read
    clips=list(durations(frames,n))
    if len(clips)!=16:return {}
    turns=read(tap.scorer,clips,limit=25)
    return paths(scene.x,p,[(0,0,1.,t)for t in turns])


def variant(x,p,counts):
    items=[]
    for word,(n,anchored,following,extent) in counts.items():
        if not (2<=len(word)<=5 and n>=4 and anchored>=2 and following>=3 and extent>=6):continue
        if (len(set(word))<2 or COUNT.search(word) or word in x[max(0,p-6):p] or
                word.startswith(x[p-1]) or word.endswith(x[p]) or word in x[p:p+3] and x[p:p+1]==word[:1]):continue
        if any(k!=word and len(k)>1 and v[0]>=n for k,v in counts.items()):continue
        items.append((word,n))
    if len(items)==1:return items[0]


def counterfactual(tap,pcm,scene,p,n,word):
    from relisten19 import mute
    t=milliseconds(n)
    if not 1100<=t<len(pcm)//32-1050:return False
    for delta in (-70,70,-830,830):
        erased=mute(pcm,t-250+delta,t+165+delta)
        views=hearings(tap,tap.extract(erased),scene,p,n)
        # Require both displaced controls to preserve corroboration.
        if (abs(delta)>400)!=(views.get(word,[0])[0]>0):return False
    return True


def focus(tap,editor,track,pcm,text):
    import numpy as np
    from once19 import read
    from teacher19 import inspect
    from timing19 import collect
    from timehead19 import predict
    from sonicpack19 import get
    from coverhead19 import measure
    from torch import inference_mode
    if getattr(track,'simultaneous',None) is None:return
    codec=tap.scorer.tokenizer
    codes=codec.encode(text)
    if len(codes)>160 or ''.join(map(codec.piece,codes))!=text:return
    frames=read(tap.extract,pcm)
    if not 20<=len(frames)==len(track.logp)<=290:return
    ev=inspect(tap.scorer,[frames],[text])[0]
    stripped=replace(ev,tokens=tuple(WORD.sub('',v)for v in ev.tokens))
    scene=collect(track,''.join(stripped.tokens),(),stripped,codec,len(pcm)//32)
    if scene is None or scene.x!=''.join(HAN.findall(text)):return
    positions=[m.start() for m in HAN.finditer(text)]
    possible=[]
    for p in range(2,len(scene.x)-1):
        if not location_ok(text,positions,p):continue
        center=round(float(scene.after[p]))
        if (not 15<=center<=len(frames)-15 or not 1<=scene.after[p]-scene.before[p]<=13
                or scene.slots[p].concurrent>.14 or np.max(track.simultaneous[center-4:center+4,0])>.17):
            continue
        possible.append((p,center))
    if not possible:return
    reader=get(tap,editor)
    early,glyph=reader.read([pcm])[0]
    covered=measure(editor.coverage,track,scene,reader,early,glyph)
    heads=editor.clocks
    avg=(predict(heads['timing'],scene.features)+predict(heads['repeatTiming'],scene.features))*.5
    active=[(p,n)for p,n in possible if covered[p,1]>=.63 and covered[p,2]>=.60
            and max(avg[p,1],covered[p,7])>=.58]
    if not 1<=len(active)<=3:return
    options=[]
    with inference_mode():
        for p,n in active:
            match=variant(scene.x,p,hearings(tap,frames,scene,p,n))
            if match:options.append((p,n,*match))
        if len(options)!=1:return
        p,n,w,support=options[0]
        if not counterfactual(tap,pcm,scene,p,n,w):return
    t=milliseconds(n)
    return [t-910,t+820],support


def review(editor,rec,pcm,text,listener,observations,info):
    if (not candidate(text) or any(info.get(k)for k in DEFER)
            or not 32*2300<=len(pcm)<=32*21100 or not getattr(editor,'coverage',None)
            or not getattr(editor,'early',None) or not hasattr(editor,'_listen')
            or not hasattr(rec,'models')):return
    track=observations.get('track')
    if track is None:
        # Only an unrevised native draft rejected for ASR boilerplate can
        # reach this path. No editing, no transferable hints or text.
        if not info.get('protected') or not NOISE.search(text):return
        track=listener(pcm) if listener is not None else editor.acoustic(rec.models,pcm)
    found=editor._listen(rec.models,lambda tap:focus(tap,editor,track,pcm,text))
    if found:
        area,n=found
        return dict(info,manual=1,review=1,detected=1,possibleMulti=1,clockReview=1,
                    mixedReview=1,regionalAgreement=n,reviewMs=area)

