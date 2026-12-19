"""Precompute label-free clock features, then independently attach training labels.

Only training sources accepted by pathdata19 may enter. A synthetic turn never
sees the intact draft in its input, including either of the alternate views.
Held meeting dates use solely natural one-best recordings with two real rereads.
"""
from pathlib import Path
from collections import Counter
import argparse,time,hashlib
import numpy as np
from score17 import align
from field19 import digest,save,load,letters,fingerprint
from clockbank19 import assigned,read
from clockphones19 import open_tracks
from clockdev19 import codec
from pathdata19 import TRAIN,material
from phonetic13 import Index
from alignment19 import Alphabet,Track
from timing19 import collect
from itertools import groupby

INPUTS=218
CATEGORIES=('any','multi','word','direct','directMulti','availableMulti','sub','clear','rhotic','first')
SCRIPTS=('timing19','timebank19','clockbank19','clockphones19','clockdev19','teacher19','junction19','lattice19','alignment19')


def label(x,ref,choices):
    y=np.zeros((len(x)+1,len(CATEGORIES)),'f')
    _,path,extra=align(ref,x)
    pos=0
    loc=0
    proposals={}
    for v in choices:
        proposals.setdefault(v.pos,[]).append(v)
    while pos<len(path):
        loc+=extra[pos]
        val=path[pos]
        if val==-1:
            end=pos+1
            while end<len(path) and path[end]==-1 and extra[end]==0:
                end+=1
            part=ref[pos:end]
            options=proposals.get(loc,())
            ok=any(c.word==part for c in options)
            prefix=any(part.startswith(c.word) or c.word.startswith(part) for c in options)
            clean=not (-2 in path[max(0,pos-2):end+2] or any(extra[max(0,pos-1):end+2]))
            y[loc]=[1,len(part)>=2,part!='儿',ok,ok and len(part)>=2,prefix and len(part)>=2,
                    0,clean and part!='儿',part=='儿',bool(prefix)]
            pos=end
        else:
            if val==-2:
                y[loc,6]=1.
            else:
                assert loc==val
            pos+=1
            loc+=1
    assert loc+extra[-1]==len(x)
    return y


def here(work,key):
    root=work/'token-clocks'
    return root/(key+'.bin'),root/(key+'-times.fp16'),root/(key+'-times.json')


def sources(work,parent,key):
    t,_,_=here(work,key)
    cfg=load(t.with_suffix('.json'))
    return dict(utterances=cfg['config'],hashes=[digest(t.with_suffix('.json')),cfg['hash']],
                labels=CATEGORIES,features=INPUTS,alphabet=digest(parent/'model/readings.gz'),
                scripts={p:digest(Path(__file__).with_name(p+'.py'))for p in SCRIPTS})


def tracks(work,parent,key,alpha):
    for p,c in open_tracks(work,parent,key):
        t=Track(alpha,p)
        t.simultaneous=c
        yield t


def examples(work,parent,key,force=True):
    t,_,_=here(work,key)
    cc=codec(parent.parent/'sayit')
    alpha=Alphabet(Index(parent/'model/readings.gz'))
    where,items,proof=assigned(work,parent,key)
    _,d,obs,g,meta=material(work,parent,key)
    assert proof==meta
    audio=tracks(work,parent,key,alpha)
    turns=read(cc,t,where,items,proof,force)
    # Clock write sorts only inside blocks of 32 batches. Retain a bounded
    # set of pending tracks and do not keep the corpus in main memory.
    b=load(t.with_suffix('.json'))['config']['batch']*32
    prior=-1
    pending={}
    block=[]
    for u in range(0,len(items)+b,b):
        for _,item in zip(range(b),turns):
            block.append(item)
        if not block:
            break
        ids={row.row for row,ev in block}
        low=min(ids)
        for k in list(pending):
            if k<low:del pending[k]
        while prior<max(ids):
            prior+=1
            a=next(audio)
            if prior in ids:
                pending[prior]=a
        for row,ev in block:
            i=row.row
            tr=pending[i]
            assert row.phase==g[i] and (row.phase=='train' or key==TRAIN[0] and not row.view)
            if row.view==-1:
                assert row.phase=='train'
                others=[]
            else:
                others=[v for j,v in enumerate(obs[i])if j!=row.view]
            sec=d[i]['seconds']
            scene=collect(tr,row.text,others,ev,cc,round(sec*1000))
            if scene is None:continue
            assert scene.features.shape==(len(scene.x)+1,INPUTS),scene.features.shape
            assert scene.x==letters(row.text)
            ref=letters(d[i]['expected']) if row.view!=-1 else letters(obs[i][0])
            yield row,scene,ref,tr,ev
        block.clear()
    assert next(turns,None)is None


def build(work,parent,key):
    t,path,info=here(work,key)
    cfg=sources(work,parent,key)
    cfg['labels']=list(cfg['labels'])
    if info.is_file() and path.is_file():
        result=load(info)
        assert result['config']==cfg and result['hash']==digest(path)
        print('cached',key,flush=True)
        return
    print('start',key,flush=True)
    started=time.perf_counter()
    count=Counter()
    records=[]
    partial=path.with_suffix('.partial')
    with partial.open('wb')as stream:
        for i,(row,scene,ref,tr,ev) in enumerate(examples(work,parent,key)):
            target=label(scene.x,ref,scene.choices)
            flag='synthetic' if row.view==-1 else row.phase
            group=flag+('/alt' if row.view>0 else '')
            count[group]+=1
            for k,n in zip(CATEGORIES,target.sum(0)):
                count[group+'/'+k]+=int(n)
            packed=np.column_stack((scene.features,target)).astype('<f2')
            assert len(packed)==len(scene.x)+1 and np.isfinite(packed).all()
            stream.write(packed.tobytes())
            records.append([row.row,row.view,row.phase,len(packed)])
            if i%2000==0:
                print(key,i,len(records),round(time.perf_counter()-started,1),flush=True)
    assert records and partial.stat().st_size==sum(z[3] for z in records)*2*(INPUTS+len(CATEGORIES))
    partial.replace(path)
    meta=dict(config=cfg,hash=digest(path),records=records,counts=dict(count))
    save(info,meta)
    print('done',key,len(records),dict(count),round(time.perf_counter()-started,1),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Validation required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('keys',choices=TRAIN,nargs='+')
    a=p.parse_args()
    for k in a.keys:
        build(a.work,a.parent,k)

