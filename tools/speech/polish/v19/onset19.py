"""Review a voiced opening even when the later draft contains Latin text.

Use only a short prefix in the timing search. No candidate is sent to
ASR or displayed as an edit. Compare the original signal with a muted
interval for a genuinely competing reading, after checking for overlap.
"""
import re
import numpy as np
from audio18 import clean,NOISE
from listen19 import moment
from support19 import SENSITIVE
from switchback19 import literal

INITIAL=re.compile(r'^(?:嗯|啊|呃|哦|这个|那个)')
WORD=re.compile(r'[一-鿿]{2,5}')
ROLE=re.compile('我们|咱们|你们|他们|她们|它们')


def zone(track,text,pcm):
    x=clean(text)
    lead=INITIAL.match(x)
    side=getattr(track,'simultaneous',None)
    if not lead or side is None or not 7<=len(x)<=96 or literal(text) or SENSITIVE.search(text):
        return
    j=lead.end()
    if not re.fullmatch('[一-鿿]{4}',x[j:j+4]) or x[j] in '我们他你她它咱':
        return
    units,_,path=track.hypotheses(text)
    if (len(path)<len(units)*.5 or ''.join(v.value for v in units[:j+4])!=x[:j+4]
            or len(path)<2):
        return
    route=dict(path)
    if j-1 not in route or j not in route or j+1 not in route:
        return
    p,q=route[j-1],route[j]
    if not (1<=q-p<=3 and route[j+1]==q+1):
        return
    left,right=track.events[p],track.events[q]
    start=moment(left)//16
    stop=moment(right)//16
    if (not 80<=start<=1380 or not 660<=stop-start<=1250 or stop+550>len(pcm)//32
            or min(left.probability,right.probability)<.52 or
            np.max(side[left.frame:right.frame+1,:2])>.15):
        return
    # Energy throughout the gap, not just a long pause or the edge of
    # a loud vowel. Frame arithmetic uses milliseconds at 16 kHz.
    wave=np.frombuffer(pcm,'<i2').astype('f')
    def energy(s):
        z=s[:len(s)//320*320].reshape(-1,320)
        return np.sqrt((z*z).mean(axis=1))
    peak=float(np.quantile(energy(wave),.87))
    local=energy(wave[(start+105)*16:(stop-125)*16])
    if peak<26 or len(local)<16:
        return
    a,b,c=np.quantile(local,[.25,.60,.85])/peak
    if a<.26 or b<.45 or c<.70:
        return
    return j,start,stop


def placement(text,j,readings):
    if len(readings)!=2:
        return
    x=clean(text)
    tail=x[j:j+4]
    if len(tail)!=4 or x.count(tail)!=1:
        return
    options=[]
    for line in readings:
        y=clean(line)
        if NOISE.search(line) or not y.startswith(x[:j]) or y.count(tail)!=1:
            return
        at=y.index(tail)
        if at==j:
            continue
        word=y[j:at]
        if (not WORD.fullmatch(word) or word in x or len(set(word))<2 or word[-1]==x[j] or
                word[0]==x[j-1] or word.startswith(('那个','这个'))):
            return
        options.append(word)
    if not options or len(set(options))!=1:
        return
    return options[0],len(options)


def reliable(result):
    if not result:
        return False
    wins,weak,_,offset=result
    return bool(len(wins)==len(weak)==6 and np.isfinite([*wins,*weak,*offset]).all() and
                min(wins)>2.0 and np.median(wins)>5.5 and max(weak)<-3.5 and
                min(a-b for a,b in zip(wins,weak))>10. and
                (not offset or np.median(offset)>4.))


def inspect(editor,rec,text,pcm,spot,views):
    j,start,stop=spot
    term=placement(text,j,views)
    if not term:
        return
    word,n=term
    x=clean(text)
    y=x[:j]+word+x[j:]
    lo,hi=start+55,stop-55
    result=editor.attribution(rec.models,pcm,x,y,lo,hi,phases=True)
    if result is None:
        return dict(incompleteCheck=1)
    if not reliable(result):
        return
    # Weak plurals and agreement are not sufficient to assign a role.
    # Only a review time is exposed, never a speaker name or number.
    trace=dict(manual=1,important=1,leadingReview=1,voicedOpening=1,agreement=n,
               detected=1,possibleMulti=1,review=1,multi=1,reviewMs=[0,min(len(pcm)//32,stop+465)])
    if ROLE.fullmatch(word) and n==2 and word in ('我们','咱们','你们'):
        trace['listenFor']=word
    return trace
