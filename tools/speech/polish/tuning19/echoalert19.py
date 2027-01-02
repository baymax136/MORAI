"""Find a compressed, repeated sound without assigning a speaker or text.

Uses only existing aligned logits, never an extra ASR pass. A readable
repetition elsewhere in the same turn nominates a two-character sequence.
The two sound peaks have to occur in order between the same aligned
anchors. The output is a short playback range. No word is exposed.
"""
import re

import numpy as np

from audio18 import clean

# These often have no reliable orthographic boundary in spontaneous speech.
SHORT=re.compile('(?:我们|咱们|你们|他们|这个|那个|一个|就是|比如|然后|因为|可能|现在|这样|这种|还有|其实)')
BUSY=('accepted','reviewMs','isolateMs','manual','keepOriginalSpan','suggestion','listenFor',
      'keepTerm','speakerConflict','multipleSpeakers','crossTalk','overlap','presence','incompleteCheck')


def locate(track,text):
    src=clean(text)
    if not 8<=len(src)<=100 or not re.fullmatch('[一-鿿]+',src):
        return
    inventory=sorted(set(SHORT.findall(src)))
    if not inventory:
        return
    units,_,path=track.hypotheses(text)
    if len(units)!=len(src) or len(path)<.62*len(src):
        return
    words=[]
    phones=[]
    for w in inventory:
        ids=track.alphabet.phones(w)
        if len(ids)==2 and min(ids)>0 and ids[0]!=ids[1]:
            words.append(w)
            phones.append(ids)
    if not words:
        return
    labels=np.asarray(phones)
    found=[]
    for (a,u),(j,v) in zip(path,path[1:]):
        if j!=a+1 or not 2<=j<=len(src)-2 or not 2<=v-u<=3:
            continue
        if text[units[a].end:units[j].start] not in ('','，',','):
            continue
        e,f=track.events[u],track.events[v]
        if min(e.probability,f.probability)<.35 or not 3<=f.frame-e.frame<=16:
            continue
        zone=track.simultaneous[e.frame:f.frame+1,:2]
        if not zone.size or not np.isfinite(zone).all() or zone.max()>.085:
            continue
        logp=track.logp[e.frame+1:f.frame,labels]
        if len(logp)<2:
            continue
        strength=np.exp(logp.max(0))
        enough=((strength.min(1)>=.40) | ((strength.min(1)>=.24)&(strength.max(1)>.78)))
        for i in np.flatnonzero(enough & (strength.sum(1)>=.96)):
            word=words[i]
            if word in src[j-2:j+2] or word[0]==src[j-1] or word[1]==src[j]:
                continue
            p,q=logp[:,i].argmax(0)+e.frame+1
            if not 1<=q-p<=4:
                continue
            # Reject conflicting sounds between the anchors or a
            # strong onset that simply reuses one of their phones.
            if (e.phone in phones[i] or f.phone in phones[i] or
                    any(ev.phone not in phones[i] for ev in track.events[u+1:v])):
                continue
            found.append((j,word,p,q))
    if len(found)!=1:
        return
    j,w,p,q=found[0]
    before=track.likelihood(src)
    after=track.likelihood(src[:j]+w+src[j:])
    if before is None or after is None or not np.isfinite([before,after]).all() or after-before<-.65:
        return
    return p,q


def review(text,obs,info):
    if (not obs or not info.get('review') or not info.get('possibleMulti')
            or any(info.get(k) for k in BUSY)
            or 'track' not in obs or type(obs.get('pcm'))is not bytes):
        return
    tr=obs['track']
    if getattr(tr,'simultaneous',None)is None:
        return
    span=locate(tr,text)
    if not span:
        return
    def ms(f):
        return (f//13)*1000+min((f%13)*80,980)
    a,b=max(0,int(ms(span[0]))-375),min(len(obs['pcm'])//32,int(ms(span[1]))+485)
    if b-a<650:
        return
    return dict(info,detected=1,possibleMulti=1,manual=1,reviewMs=[a,b],echoReview=1)
