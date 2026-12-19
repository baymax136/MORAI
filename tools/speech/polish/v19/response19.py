"""Localize a short answer or a second voice omitted in overlapping speech.

A phrase repeated by the two whole-file perturbations can belong to
another speaker. Never write it into the main transcript, expose a
guessed answer or treat it as the first speaker changing their mind.
"""
from difflib import SequenceMatcher
import re
import numpy as np

from audio18 import clean,LITERAL,NOISE

KEEP=re.compile('不要改|按原文|保留|逐字|照抄|转述|原封|原话|口令|登录|密码|合同原文|验证码|电话|银行账户|身份证|对白|示范|台词|剧本|逐句|引用')
PLAIN=re.compile('[一-鿿，、。！？：；,.:;!?… ]{8,145}')


def inside(x,v):
    result=set()
    if not v or not PLAIN.fullmatch(v) or KEEP.search(v) or NOISE.search(v):return result
    y=clean(v)
    for op,p,q,m,n in SequenceMatcher(None,x,y,autojunk=False).get_opcodes():
        if op!='insert' or not 2<=n-m<=5 or not 2<=p<=len(x)-2 or m<2 or len(y)-n<2:continue
        w=y[m:n]
        if w in x[max(0,p-5):p+5] or not re.fullmatch('[一-鿿]+',w):continue
        if x[p-2:p]!=y[m-2:m] or x[p:p+2]!=y[n:n+2]:continue
        if x.count(x[p-2:p+2])!=1 or y.count(x[p-2:p]+w+x[p:p+2])!=1:continue
        result.add((p,w))
    return result


def match(text,others):
    if (not PLAIN.fullmatch(text) or KEEP.search(text) or LITERAL.search(text)
            or NOISE.search(text) or len(others)!=2):return
    x=clean(text)
    if not 7<=len(x)<=104:return
    choices=inside(x,others[0])&inside(x,others[1])
    if len(choices)==1:return next(iter(choices))


def audible(tap,pcm,d,w):
    from clockwave19 import isolated,clocks
    from microasr19 import read
    masks=clocks(pcm,d.begin,d.end)
    if not masks:return
    windows=[]
    # The untouched audio has wide and short contexts. Compare the same
    # two long contexts for all five masks, in a single decoder batch.
    for i,source in enumerate([pcm,*[q[-1]for q in masks]]):
        parts=list(isolated(source,d.begin,d.end))
        if len(parts)!=12:return
        for j in ((0,1,3,5,9,10)if not i else(0,10)):
            windows.append(parts[j][-1])
    trials=read(tap.scorer,tap.extract.batch(windows),limit=23)
    if any(not t.finished or '�'in t.text for t in trials):return
    hits=[int(w in clean(z.text))for z in trials]
    return (sum(hits[:6])>=4 and min(sum(hits[6:8]),sum(hits[8:10]))>=1 and
            sum(hits[6:10])>=3 and sum(hits[10:])==0)


def localize(tap,pcm,track,text,p,w):
    from teacher19 import inspect
    from pulse19 import evaluate
    from once19 import read
    from clockwave19 import milliseconds
    codec=tap.scorer.tokenizer
    ids=codec.encode(text)
    if len(ids)>155 or ''.join(map(codec.piece,ids))!=text:return
    f=read(tap.extract,pcm)
    if not 10<=len(f)==len(track.logp)<=298:return
    obs=inspect(tap.scorer,[f],[text])[0]
    d=evaluate(tap.scorer,f,text,obs,[(p,w)])[0]
    if not d.complete or not 2<=d.begin<=d.end<=len(f)-2 or not 1<=d.extra<=11:return
    if d.claim< -11.:return
    lo,hi=round(d.begin)-2,round(d.end)+3
    segment=track.simultaneous[lo:hi]
    if (not np.isfinite(segment).all() or segment[:,0].max()<.86 or
            segment[:,1].max()<.47 or np.sum(segment[:,0]>.6)<2):return
    if not audible(tap,pcm,d,w):return
    return [max(0,milliseconds(d.begin)-760),min(len(pcm)//32,milliseconds(d.end)+895)]


def mark(editor,recognizer,pcm,track,text,others):
    activity=getattr(track,'simultaneous',None)
    if (activity is None or not hasattr(editor,'_listen') or not getattr(editor,'clocks',None)
            or not 32*1230<=len(pcm)<=32*22200 or len(activity)<10 or activity[:,0].max()<.86):return
    pair=match(text,others)
    if not pair:return
    area=editor._listen(recognizer.models,lambda tap:localize(tap,pcm,track,text,*pair))
    if area:
        return dict(manual=1,detected=1,possibleMulti=1,overlap=1,hiddenSpeech=1,
                    responseReview=1,reviewMs=area)
