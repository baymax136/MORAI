"""Train-side weak word locations from reference bigrams and independent CTC anchors.

One clip-level label per occurrence. Missing bigrams are identified in all
three first-pass decodes for diagnostics only. No reference timestamps or
recognition labels are supplied to the network.
"""
from pathlib import Path
from collections import Counter
import argparse,time
import numpy as np
from field19 import load,save,digest,fingerprint,letters,h
from pathdata19 import material,TRAIN,READER,SPEAKER,raw_frames
from score17 import align
from alignment19 import Alphabet,Track
from phonetic13 import Index
from voicelist19 import WORDS

KNOWN={s:i for i,s in enumerate(WORDS)}


def spans(track,gold,reads):
    units,_,pairs=track.hypotheses(gold)
    centres={i:track.events[j].frame for i,j in pairs}
    if not units:
        return []
    edges={-1:-1,len(units):len(track.logp),**centres}
    xs=sorted(edges)
    ticks=np.interp(np.arange(len(units)),xs,[edges[i]for i in xs])
    mapped=[align(gold,letters(s))[1]for s in reads]
    labels=[]
    for i,(x,y) in enumerate(zip(units,units[1:])):
        k=KNOWN.get(x.value+y.value)
        if k is None or x.end!=y.start:
            continue
        mid=round((ticks[i]+ticks[i+1])/2)
        ok=int(i in centres)+int(i+1 in centres)
        lost=[int(a[x.start]==a[y.start]==-1)for a in mapped]
        labels.append([k,max(0,min(mid,len(track.logp)-1)),ok,sum(lost),lost[0]])
    return labels


def registry(work,parent):
    files={}
    held=set()
    data={}
    parts={}
    for panel in TRAIN:
        key,refs,reads,roles,facts=material(work,parent,panel)
        files[panel]=facts
        data[panel]=(key,refs,reads,roles)
        held.update(h(row['expected'])for row,role in zip(refs,roles)if role=='validation')
    days={s:set()for s in ('train','validation')}
    text={s:set()for s in days}
    used={s:set()for s in days}
    for panel,(key,refs,reads,roles) in data.items():
        labels=[]
        for row,role in zip(refs,roles,strict=True):
            a=h(row['expected'])
            v=row['sha256']
            if role=='train' and a in held or role!='train' and panel!=TRAIN[0]:
                labels.append(None)
                continue
            assert role in used and v not in used['train'] and v not in used['validation']
            used[role].add(v)
            text[role].add(a)
            if 'day' in row:
                days[role].add(row['day'])
            labels.append(role)
        parts[panel]=labels
    for groups in (used,text,days):
        assert all(groups.values()) and not groups['train']&groups['validation']
    proof=dict(inputs=files,words=list(WORDS),member=fingerprint(parts),
        pcm={k:fingerprint(sorted(v))for k,v in used.items()},days={k:sorted(v)for k,v in days.items()},
        clips={k:len(v)for k,v in used.items()},code=digest(Path(__file__)))
    return data,parts,proof


def locations(work,parent,create=False):
    from traces19 import read
    folder=work/'wordpath'
    file=folder/'labels.json'
    reg=folder/'registry.json'
    data,parts,proof=registry(work,parent)
    if reg.exists() or not create:
        meta=load(reg)
        assert meta['proof']==proof and digest(file)==meta['hash']
        return load(file),meta
    alpha=Alphabet(Index(parent/'model/readings.gz'))
    result={}
    counts={k:Counter()for k in ('train','validation')}
    seen={k:Counter()for k in counts}
    start=time.monotonic()
    for panel,(source,refs,reads,_)in data.items():
        seq=(read(work,panel,READER,SPEAKER) if panel==TRAIN[0] else raw_frames(work,*source))
        records=[]
        for i,((p,c),row,lines,role)in enumerate(zip(seq,refs,reads,parts[panel],strict=True)):
            if role is None:
                continue
            labels=spans(Track(alpha,p),letters(row['expected']),lines)
            counts[role].update(clips=1,frames=len(p),positions=len(labels),
                                exact=sum(z[2]==2 for z in labels),missing=sum(z[4]for z in labels),
                                unanimous=sum(z[3]==3 for z in labels))
            seen[role].update(WORDS[z[0]]for z in labels)
            records.append([i,row['sha256'],role,len(p),labels])
        result[panel]=records
        print(panel,len(records),int(time.monotonic()-start),flush=True)
    assert min(seen['train'][s]for s in WORDS)>=100
    save(file,result)
    meta=dict(hash=digest(file),proof=proof,totals=counts,frequency=seen)
    save(reg,meta)
    print(counts,flush=True)
    return result,meta


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    a=p.parse_args()
    locations(a.work,a.parent,True)

