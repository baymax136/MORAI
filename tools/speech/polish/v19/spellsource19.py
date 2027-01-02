"""Frozen training frames, authentic training-day omissions and common vocabulary.

Only use the train/validation partitions that were already frozen for the
existing acoustic readers. No controls from the inference benchmark.
"""
from pathlib import Path
from collections import Counter
from dataclasses import dataclass
import re
import numpy as np
from ctc19 import units,inventory
from field19 import h,digest,letters,data,save,load,fingerprint
from frames19 import read_frames
from pathdata19 import material,TRAIN
from phonetic13 import Index
from score17 import align,omissions
from weights19 import TAPS


SOURCES=(*TRAIN,'extension/aishelltrain','fleurstrain','foreigntrain')
BLANK,UNKNOWN,SWITCH='□','◇','◉'


@dataclass
class Sample:
    data:np.ndarray
    ref:list
    phones:list
    draft:str
    group:str
    uid:str
    role:str
    bonus:bool
    gaps:tuple=()
    chars:tuple=()


def source(work,parent,key):
    if key in TRAIN:
        (where,tag),refs,heard,roles,proof=material(work,parent,key)
        drafts=[v[0] for v in heard]
        assert all(r['split']=='train'for r in refs) if key=='extension' else True
    else:
        where,tag=(work/'extension','aishelltrain')if key.startswith('extension/')else(work,key)
        refs=data(where,tag)
        if key=='foreigntrain':
            roles=['validation' if r['speaker']in (5,14,13)else 'train' for r in refs]
        elif key=='fleurstrain':
            roles=['validation' if int(h(letters(r['expected']))[:5],16)%12==0 else 'train' for r in refs]
        else:
            assert key=='extension/aishelltrain'
            assert all(z['split']=='train' and int(h(z['speaker'])[:5],16)%19>=3 for z in refs)
            roles=['train']*len(refs)
        drafts=['']*len(refs)
        proof=dict(manifest=fingerprint(refs),groups=fingerprint(roles),features=load(where/'layers'/(tag+'.json'))['hash'])
    levels,pairs=read_frames(where,tag)
    assert tuple(levels)==tuple(TAPS)
    assert len(pairs)==len(refs)==len(roles)==len(drafts)
    assert proof['features']==digest_from_index(where,tag)
    return pairs,drafts,roles,proof


def digest_from_index(where,tag):
    return load(where/'layers'/(tag+'.json'))['hash']


def vocabulary(rows,size):
    freq=Counter(c for r in rows if r.role=='train' for c in r.ref if c!=SWITCH)
    chars=[s for s,_ in sorted(freq.items(),key=lambda z:(-z[1],z[0]))[:size-3]]
    assert len(chars)==size-3 and all(re.fullmatch('[一-鿿]',s) for s in chars)
    return BLANK+UNKNOWN+SWITCH+''.join(chars)


def build(work,parent,size):
    book=inventory(Index(parent/'model/readings.gz'))
    hold=load(work/'dual17'/'train.json')['hold']
    assert hold==3
    refs=set()
    stats={}
    proofs={}
    cache={}
    for name in SOURCES:
        cache[name]=source(work,parent,name)
        pairs,_,roles,proofs[name]=cache[name]
        refs.update(h(row['expected']) for (row,_),role in zip(pairs,roles) if role=='validation')
    examples=[]
    per_group={'train':set(),'validation':set()}
    seen=set()
    for name,(pairs,drafts,roles,_) in cache.items():
        counts=Counter()
        for (row,x),draft,role in zip(pairs,drafts,roles,strict=True):
            key=h(row['expected'])
            if role=='train' and key in refs:
                counts['conflict']+=1
                continue
            uid=row['sha256']
            assert uid not in seen
            seen.add(uid)
            expected=row['expected']
            seq=units(expected)
            tokens=[SWITCH if c[0].isascii() else c for c in seq]
            phon=[411 if c==SWITCH else book.get(c,0)for c in tokens]
            if not phon or len(tokens)>130 or not all(phon) or len(tokens)+sum(a==b for a,b in zip(phon,phon[1:]))>len(x):
                counts['skip']+=1
                continue
            per_group[role].add(key)
            t=letters(expected)
            gaps=()
            if draft and len(t)==len(tokens) and ''.join(tokens)==t:
                path=align(t,letters(draft))[1]
                gaps=tuple(omissions(path))
            counts.update({role:1,role+'Gaps':len(gaps),role+'Chars':len(tokens),role+'Frames':len(x)})
            examples.append(Sample(x,tokens,phon,draft,name,uid,role,bool(gaps),gaps))
        stats[name]=counts
        print('source',name,dict(counts),flush=True)
    assert not per_group['train']&per_group['validation']
    chars=vocabulary(examples,size)
    ids={c:i for i,c in enumerate(chars)}
    train=[]
    val=[]
    for row in examples:
        seq=[ids.get(c,1) for c in row.ref]
        if len(seq)+sum(a==b for a,b in zip(seq,seq[1:]))>len(row.data):
            stats[row.group]['repeatOverflow']+=1
            continue
        row.chars=tuple(seq)
        if row.role=='train':
            train.append(row)
        elif row.group=='conference19':
            val.append(row)
    proof=dict(schema=1,script=digest(Path(__file__)),levels=list(TAPS),stats=stats,sources=proofs,
               train=fingerprint([z.uid for z in train]),validation=fingerprint([z.uid for z in val]),
               n=len(train),held=len(val),registry={k:fingerprint(sorted(v))for k,v in per_group.items()},
               vocab=fingerprint(chars))
    return train,val,chars,proof

