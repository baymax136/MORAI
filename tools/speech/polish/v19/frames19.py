"""Cache frozen activations for repeatable experiments, exclusively in WORK."""
from pathlib import Path
import argparse,hashlib,random,sys,tarfile,time
from field19 import data,raw,load,save,digest,samples,letters,h,fingerprint


def fleurs(work):
    from readings14 import prepare
    prepare(work,'train',only=True)
    folder=work/'fleurstrain'
    folder.mkdir(exist_ok=True)
    labels=(work/'mt5/train.tsv').read_text('utf8').splitlines()
    denied={h(r['expected']) for name in ('speech19','dev19') for r in data(work,name)}
    pool={}
    for line in labels:
        group,name,text,_,_,n,gender=line.split('\t')
        s=letters(text)
        if not 8<=len(s)<=100 or not 32000<=int(n)<19*16000 or h(text) in denied:
            continue
        if not all('一'<=c<='鿿' for c in s):
            continue
        pool[name]=dict(source='FLEURS-train',code=name,expected=text,cluster=group)
    rows=[]
    with tarfile.open(work/'train.tar.gz','r|gz') as archive:
        for item in archive:
            name=Path(item.name).name
            if name not in pool or not item.isfile():
                continue
            row=pool.pop(name)
            a=samples(archive.extractfile(item).read())
            row.update(sha256=hashlib.sha256(a).hexdigest(),seconds=len(a)/32000.,
                       audio='fleurstrain/'+name+'.pcm')
            (work/row['audio']).write_bytes(a)
            rows.append(row)
    assert not pool and len(rows)>1900
    rows.sort(key=lambda r:r['code'])
    save(folder/'manifest.json',rows)
    print('FLEURS',len(rows),sum(z['seconds'] for z in rows),flush=True)


def frames(work,name,acoustic,step=12):
    import numpy as np
    root=work/'layers'
    root.mkdir(exist_ok=True)
    clips=data(work,name)
    path=root/(name+'.fp16')
    meta=root/(name+'.json')
    head=dict(source=fingerprint([z['sha256'] for z in clips]),levels=list(acoustic.levels),
              encoder=digest(Path(__file__).with_name('encoder19.py')),order='frames,tap,channel')
    if path.exists() and meta.exists():
        known=load(meta)
        if all(known[k]==v for k,v in head.items()) and known['hash']==digest(path):
            print('cached',name,len(clips),flush=True)
            return
    lengths=[]
    start=time.time()
    with path.open('wb') as stream:
        for i in range(0,len(clips),step):
            x=[raw(work,r) for r in clips[i:i+step]]
            batch=acoustic.batch(x)
            for a in batch:
                out=a.cpu().contiguous().numpy()
                assert out.dtype==np.float16 and out.shape[1:]==(len(acoustic.levels),1024)
                stream.write(out.tobytes())
                lengths.append(len(out))
            if i%(step*15)==0:
                print(name,len(lengths),round(time.time()-start,1),flush=True)
    assert path.stat().st_size==sum(lengths)*2*1024*len(acoustic.levels)
    save(meta,dict(**head,hash=digest(path),lengths=lengths))
    print('done',name,len(lengths),sum(lengths),round(time.time()-start,1),flush=True)


def read_frames(work,name,check=True):
    import numpy as np
    folder=work/'layers'
    meta=load(folder/(name+'.json'))
    path=folder/(name+'.fp16')
    assert meta['encoder']==digest(Path(__file__).with_name('encoder19.py'))
    if check:
        assert digest(path)==meta['hash']
    clips=data(work,name)
    assert meta['source']==fingerprint([z['sha256'] for z in clips])
    lens=meta['lengths']
    data0=np.memmap(path,dtype='<f2',mode='r',shape=(sum(lens),len(meta['levels']),1024))
    ends=np.cumsum([0]+lens)
    return meta['levels'],[(r,data0[ends[i]:ends[i+1]]) for i,r in enumerate(clips)]


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    work,models=map(Path,sys.argv[1:3])
    panels=sys.argv[3:]
    if 'fleurstrain' in panels and not (work/'fleurstrain/manifest.json').exists():
        fleurs(work)
    from encoder19 import Acoustic,torch
    torch.set_num_threads(4)
    model=Acoustic(models)
    for name in panels:
        frames(work,name,model)

