"""Attach measured band movement to the already checked alignment tables."""
import argparse
from pathlib import Path
from collections import defaultdict
import numpy as np
from field19 import digest,save,load,raw
from pathdata19 import material,raw_frames,assemble,READER,SPEAKER
from traces19 import read
from alignment19 import Alphabet,Track
from phonetic13 import Index
from junction19 import intervals
from envelope19 import local,envelope,CHANNELS
from lattice19 import SWAP


def key(work,panel):
    root=Path(__file__).resolve().parent
    assert not set(CHANNELS)&set(SWAP)
    folder=work/'paths'
    return dict(panel=panel,base=digest(folder/(panel+'.json')),channels=list(CHANNELS),
           code={k:digest(root/(k+'.py')) for k in ('pathdata19','envelope19','envelopebuild19')})


def build(work,parent,panel):
    record=key(work,panel)
    source,reference,heard,groups,provenance=material(work,parent,panel)
    m=load(work/'paths'/(panel+'.json'))
    target=work/'waveforms'
    target.mkdir(exist_ok=True)
    path=target/(panel+'.fp16')
    doc=path.with_suffix('.json')
    base=work/'paths'/(panel+'.fp16')
    assert m['hash']==digest(base) and m['key']==provenance
    if doc.exists():
        old=load(doc)
        assert old['key']==record and old['hash']==digest(path) and path.stat().st_size==base.stat().st_size
        print('cached',panel,m['counts'],flush=True)
        return
    x=np.memmap(base,'<f2','r').reshape(-1,88)
    records=defaultdict(list)
    for n,role,i,j,h in m['records']:
        records[i].append((n,role,j,h))
    alpha=Alphabet(Index(parent/'model/readings.gz'))
    seq=(read(work,panel,READER,SPEAKER) if panel=='conference19' else raw_frames(work,*source))
    cols=sorted(set(range(64))-set(SWAP))
    count=0
    with path.with_suffix('.part').open('wb') as f:
        for i,(row,(p,c)) in enumerate(zip(reference,seq,strict=True)):
            if not records[i]:
                continue
            pcm=raw(source[0],row)
            a=envelope(pcm)
            t=Track(alpha,p)
            t.simultaneous=c
            for n,role,j,h in records[i]:
                assert groups[i]==role and row['sha256']==h
                _,spans,original=intervals(t,heard[i][j],round(1000*row['seconds']))
                data=x[count:count+n].copy()
                assert len(spans)==n and np.array_equal(data[:,cols],original[:,cols].astype('<f2'))
                data[:,CHANNELS]=local(a,spans)
                assert np.isfinite(data).all()
                data.tofile(f)
                count+=n
            if not i%500:
                print(panel,i,count,flush=True)
    assert count==len(x)
    path.with_suffix('.part').replace(path)
    assert path.stat().st_size==base.stat().st_size
    save(doc,dict(key=record,hash=digest(path),positions=count))
    print('finished',panel,count,flush=True)


def concat_digest(files):
    import hashlib
    h=hashlib.sha256()
    for name in files:
        with name.open('rb') as f:
            for part in iter(lambda:f.read(1048576),b''):
                h.update(part)
    return h.hexdigest()


def join(work,parent,panels):
    baseline=assemble(work,parent,panels)/'junction'
    prior=load(baseline/'data.json')
    base=[work/'paths'/(k+'.fp16') for k in panels]
    assert concat_digest(base)==prior['hash']
    folder=work/'wavefit'/'-'.join(panels)/'junction'
    folder.mkdir(exist_ok=True,parents=True)
    files=[]
    extension={}
    for name in panels:
        path=work/'waveforms'/(name+'.fp16')
        data=path.with_suffix('.json')
        spec=load(data)
        assert spec['key']==key(work,name) and spec['hash']==digest(path)
        assert spec['positions']*176==path.stat().st_size==(work/'paths'/path.name).stat().st_size
        files.append(path)
        extension[name]=dict(meta=digest(data),raw=spec['hash'])
    sources=dict(prior['sources'],envelope=extension)
    spec=dict(prior,hash=concat_digest(files),sources=sources)
    data=folder/'data.json'
    packed=data.with_suffix('.fp16')
    if not data.exists():
        import shutil
        with packed.with_suffix('.part').open('wb') as out:
            for name in files:
                with name.open('rb') as src:
                    shutil.copyfileobj(src,out)
        packed.with_suffix('.part').replace(packed)
        save(data,spec)
    assert load(data)==spec and digest(packed)==spec['hash']
    print(folder.parent,prior['counts'],flush=True)
    return folder.parent


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('--join',action='store_true')
    p.add_argument('panels',choices=('conference19','speech19','extension'),nargs='+')
    a=p.parse_args()
    if a.join:
        join(a.work,a.parent,a.panels)
    else:
        for panel in a.panels:
            build(a.work,a.parent,panel)
