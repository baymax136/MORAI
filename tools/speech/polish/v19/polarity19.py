"""Listen-back for unresolved polarity. Never emits or inserts a candidate.

A short negation can be reduced to one frame. Conversely, a phone at a
word boundary can be part of the next word. Require competing glyphs at a
specific slot, separate whole and local agreement, and a dependence on
actual speech at that time. Review only, even if confidence is high.
"""
import re
import numpy as np
from audio18 import clean
from qualifier19 import POLAR
from clockwave19 import isolated,milliseconds,surrounding

STOP=re.compile('不|没|勿|别|未|非|否|無|无|无需|严禁')
BLOCK=re.compile('数字|数量|金额|千万|地址|车牌|药|密码|账号|口令|合同|签字|收据|账户|药品|验证码|录音|模仿|保留|转义|示例|不要改|原文|原话|逐字|表演|一句话|名字|称为|照抄')


def choices(scene,primary,secondary,track):
    x=scene.x
    if not 7<=len(x)<=96 or BLOCK.search(scene.text):return
    for c in scene.choices:
        p,z=c.pos,c.word
        if (not 2<=p<=len(x)-2 or c.peers or c.score< -5. or c.rank>3 or
                scene.slots[p].concurrent>.177):continue
        double=bool(len(z)==2 and (POLAR.fullmatch(x[p-1]+z) or POLAR.fullmatch(z+x[p])))
        if not double and z not in ('不','没'):continue
        if STOP.search(x[max(0,p-2):p+2]) or x.count(x[p-2:p+2])!=1:continue
        if x[p-1]==x[p] or (not double and c.score< -2.8):continue
        a=(primary[p]+secondary[p])*.5
        if a[0]<.45 or a[2]<.55 or max(a[3],a[5])<.52:continue
        if c.rank>1 and a[1]<.58:continue
        if not double and max(a[0],a[1])<.8 and (a[5]>.35 or a[3]<.56 or c.score< -1.7):continue
        frame=round(float(scene.after[p-1] if double and POLAR.fullmatch(x[p-1]+z) else scene.after[p]))
        if not 4<=frame<=len(track.logp)-4:continue
        start,stop=frame-1,frame+3
        if np.max(track.simultaneous[start:stop,0])>.18:continue
        char='没' if '没'in z else '不'
        ids=track.alphabet.mapping.get(char)
        if not ids or float(track.logp[start:stop,list(ids)].max())< -5.4:continue
        if not double and set(ids).intersection(track.alphabet.mapping.get(x[p],())):continue
        yield c,frame,double


def agrees(x,c,reading):
    if not reading:return False
    p,z=c.pos,c.word
    pair=surrounding(x,p,z,reading)
    return pair[0]>=1 and pair[1]>=4


def votes(tap,pcm,x,c,frame):
    from microasr19 import read
    samples=[u for j,u in enumerate(isolated(pcm,frame,frame+1)) if j in (0,1,2,3,4,7,9,10,11)]
    if len(samples)<7:return []
    result=read(tap.scorer,tap.extract.batch([s[-1] for s in samples]),limit=23)
    return [j for j,v in enumerate(result) if v.finished and '�' not in v.text and agrees(x,c,v.text)]


def window(tap,rec,pcm,text,state,scene,primary,secondary,track):
    from audio18 import review
    from relisten19 import mute
    options=list(choices(scene,primary,secondary,track))
    if not 1<=len(options)<=3:return
    packet=state.get('packet')
    if packet is None:
        packet=review(rec,pcm,initial=text)
        state['packet']=packet
    heard=packet['heard']
    if len(heard)!=3 or heard[0]!=text:return
    x=scene.x
    options=[u for u in options if any(agrees(x,u[0],v) for v in heard[1:])]
    if len(options)!=1:return
    c,frame,double=options[0]
    ms=milliseconds(frame)
    dur=len(pcm)//32
    if ms<350 or ms+320>=dur:return
    original=votes(tap,pcm,x,c,frame)
    if len(original)<2:return
    # The unprompted readings must disappear after erasing the target.
    # Reject uncertainty elsewhere in the sentence. Never reveal the word
    # used to test the location, even to the listener.
    for delta in (0,-36,36):
        masked=mute(pcm,ms-75+delta,ms+225+delta)
        if votes(tap,masked,x,c,frame):return
    return [max(0,ms-760),min(dur,ms+950)],len(original),double

