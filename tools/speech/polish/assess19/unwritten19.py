"""Attach an audio bookmark when aligned rereads leave an unresolved omission.

The alternative words are deliberately not exposed. Even two matching
Qwen rereads of a noisy sentence can hallucinate the same final words.
Only the original recording and its unmodified draft reach the user.
"""
import re
import math
from audio18 import clean
from listen19 import moment
import notice19 as checks

TAIL=re.compile('[一-鿿]{2,5}')
EXTRA=checks.LOCKS+('polarityCheck','pairedReview','manualOverride','markedTime','timeReview',
                    'isolateMs','keepNumber','keepArguments','quoted','verbatim','keepRecord')
JOIN=re.compile(r'([一-鿿])不\1$')
SPOKEN=re.compile('^(?:嗯|嗯哼|呃|啊|哦|哎|哎呀|咦|哈|呀|哟|呵呵|嗯嗯|哈哈)+$')


def possible(x,y,z,alphabet=None):
    """One insert only. Weak evidence is allowed only on a repeated sound."""
    for variant,other in ((y,z),(z,y)):
        if len(variant)-len(x) not in range(2,6) or other not in (x,variant):
            continue
        n=len(variant)-len(x)
        for p in range(3,len(x)+1):
            word=variant[p:p+n]
            if (x[:p]+word+x[p:]!=variant or not TAIL.fullmatch(word)
                    or checks.NUMBER.search(word) or checks.PARTICLES.fullmatch(word) or SPOKEN.fullmatch(word)):
                continue
            if p==len(x):
                # Two decodes restoring a lost tail, or a fused /AB-BC/
                # boundary with the same final sound in the original text.
                same=(word[0]==x[p-1] or (alphabet is not None and
                      set(alphabet.mapping.get(x[p-1],())) & set(alphabet.mapping.get(word[0],()))))
                if other==variant or (n>=2 and same and word[-1]!=x[p-1]):
                    yield p,'tail',other==variant
                continue
            if len(x)-p<2 or x.count(x[p-3:p+2])!=1:continue
            if other==variant and word not in x[p-3:p+3]:
                yield p,'between',True
            elif (x[p:p+n+1]==x[p-1]+word and x[p-1]==word[-1] and JOIN.fullmatch(x[p-1]+word)
                  and x[p-2:p-1]!=word[0] and variant.count(x[p-1]+word)==2):
                yield p,'repeat',False


def placement(track,text,n,at,kind,agreed):
    x=clean(text)
    u,_,pairs=track.hypotheses(text)
    events=track.events
    activity=getattr(track,'simultaneous',None)
    if (len(x)!=len(u) or len(pairs)<max(5,.69*len(x)) or not events or activity is None
            or any(z.number or z.phone<0 for z in u[at-2:at+2])):
        return
    left=[(i,t) for i,t in pairs if at-2<=i<at and events[t].probability>=.55]
    if not left:return
    j,q=left[-1]
    a=moment(events[q])//16
    if kind=='tail':
        if j!=at-1 or not 290<=n-a<=1250:return
        b=n
        if agreed:
            if not any(e.probability>=.25 for e in events[q+1:]):return
        elif len(left)<2 or n-a<480 or events[q].probability<.83 or '。' in text[u[j].end:]:return
        hi=len(track.logp)-1
    else:
        right=[(i,t) for i,t in pairs if at<=i<at+2 and events[t].probability>=.55]
        if not right:return
        k,s=right[0]
        if k-j>2 or s<=q:return
        if re.search('[。！？：；!?;:]',text[u[j].end:u[k].start]):return
        b=moment(events[s])//16
        hi=events[s].frame
        if (not 260<=b-a<=1280 or s-q<k-j or not any(e.probability>.28 for e in events[q+1:s])):
            return
        if kind=='repeat' and (j!=at-2 or k!=at or b-a<550):return
    span=activity[events[q].frame:hi+1,:2]
    # Localize disputed audio only. A faint second voice can contaminate
    # the outer anchor, but reject sustained interference in the gap.
    if not span.size or not math.isfinite(float(span.max())):return
    if float(span.max())>.23 and not (agreed and kind=='between' and len(span)>=4
            and float(span.max())<=.5 and float(span[1:-1].max())<=.22):return
    return [max(0,a-380),min(n,b+340)]


def review(text,state,info):
    if (not state or not info.get('review') or any(info.get(k) for k in EXTRA)
            or not isinstance(text,str) or not 5<=len(text)<=96
            or any(v and 'fallback' in k.lower() for k,v in info.items())
            or any(g.search(text) for g in (checks.LITERAL,checks.NOISE,checks.EXACT))
            or checks.RevisionFilter.literal(text)):
        return
    pcm=state.get('pcm')
    packet=state.get('packet')
    t=state.get('track')
    from audio19 import validate_packet
    if not pcm or not packet or not t or not validate_packet(packet,pcm) or packet['heard'][0]!=text:
        return
    x,y,z=map(clean,packet['heard'])
    if not 5<=len(x)<=88 or not 950<=len(pcm)//32<=16200:return
    matches=set(possible(x,y,z,t.alphabet))
    if len(matches)!=1:return
    p,what,agreed=next(iter(matches))
    interval=placement(t,text,len(pcm)//32,p,what,agreed)
    if not interval:return
    if state.get('guarded'):
        # The wider turn was crowded. Only a repeated sound with a
        # well-localized quiet interior can receive an anonymous marker.
        if what!='repeat':return
        low,high=interval
        section=t.simultaneous[(low+380)//80:(high-340)//80+1,:2]
        if not section.size or not math.isfinite(float(section.max())) or float(section.max())>.12:return
    safe={k:v for k,v in info.items() if k not in ('listenFor','excerpt','suggestion','pendingEdit')}
    return dict(safe,manual=1,review=1,reviewMs=interval,possibleMulti=1,detected=1,gapReview=1,
                unconfirmedGap=1,uncertainSpan=what,acousticConflict=1)

