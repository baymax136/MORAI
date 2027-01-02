"""Localize a disagreement in a low-confidence stretch without writing either reading."""
import math
import re
from audio18 import clean
from listen19 import moment
from recovery17 import changed_region
from retakecheck19 import BARRIERS,NOISE,LITERAL

STOP=BARRIERS+('manual','reviewMs','speakerConflict','crossTalk','crowded','keepHistory',
               'keepOriginalSpan','keepIdentity','keepContrast','keepCritical','timeMarked')
BLOCK=re.compile('照录|原字|保留|人名|隐私|口令|密码|逐字|禁止改|别改|不要改|原样|原封不动')


def region(track,pcm,text,x,y):
    a,b,c=changed_region(x,y)
    if not (3<=a and b<=len(x)-2 and 2<=b-a<=5 and 2<=c-a<=5 and abs(b-c)<=2):return
    if not re.fullmatch('[一-鿿]+',x[a-3:b+2]+y[a:c]):return
    if x.count(x[a-3:b+2])!=1 or y.count(y[a-3:c+2])!=1:return
    units,_,hits=track.hypotheses(text)
    if not units or len(hits)<.52*len(units):return
    # Index in the display script, not bytes or the punctuation-stripped draft.
    u=[j for j,t in enumerate(units) if len(clean(text[:t.start]))==a and t.value==x[a]]
    if len(u)!=1:return
    i=u[0]
    j=i+b-a
    if i<2 or j+1>=len(units) or text[units[i].start:units[j-1].end]!=x[a:b]:return
    if any(z.number or z.phone<0 for z in units[i-2:j+2]):return
    if re.search('[。？！；;?!…：:]',text[units[i-2].start:units[j+1].end]):return
    # Look for real acoustic anchors either side. A declaration on text
    # alone is not sufficient to time a replay or open a new alert.
    events=track.events
    left=[(m,t) for m,t in hits if i-3<=m<i and events[t].probability>=.55]
    right=[(m,t) for m,t in hits if j<=m<=j+2 and events[t].probability>=.55]
    if not left or not right:return
    m,t=left[-1]
    n,r=right[0]
    lo=moment(events[t])//16
    hi=moment(events[r])//16
    if not 0<=lo<hi<=len(pcm)//32 or not 340<=hi-lo<=2200:return
    s=track.likelihood(x)
    z=track.likelihood(y)
    if s is None or z is None or not math.isfinite(z-s) or z-s< -4.5:return
    return lo,hi


def inspect(text,state,info):
    """Never expose the disputed words as suggestions or accepted text."""
    if (not state or not info.get('possibleMulti') or any(info.get(k)for k in STOP) or
            any(v and 'fallback' in k.lower() for k,v in info.items()) or not isinstance(text,str) or not 8<=len(text)<=140
            or any(p.search(text) for p in (NOISE,LITERAL,BLOCK))):return
    pcm=state.get('pcm')
    track=state.get('track')
    packet=state.get('packet')
    from audio19 import validate_packet
    if not pcm or track is None or not packet or not validate_packet(packet,pcm) or packet['heard'][0]!=text:return
    x,y,z=map(clean,packet['heard'])
    if y!=z or x==y:return
    interval=region(track,pcm,text,x,y)
    if not interval:return
    lo,hi=interval
    cleaned={k:v for k,v in info.items() if k not in ('suggestion','listenFor','excerpt')}
    return dict(cleaned,review=1,manual=1,detected=1,acousticConflict=1,
                reviewMs=[max(0,lo-260),min(len(pcm)//32,hi+260)])

