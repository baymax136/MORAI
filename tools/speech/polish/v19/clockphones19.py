"""Bounded syllable and cross-talk cache solely for training."""
from pathlib import Path
from field19 import save,load,digest
from pathdata19 import TRAIN,READER,SPEAKER,raw_frames,material
from traces19 import read
import time,sys
import numpy as np


def parameters(work,parent,key):
    if key not in TRAIN:
        raise ValueError('Training observations only')
    where,ref,_,_,proof=material(work,parent,key)
    file=work/'token-clocks'/(key+'-phones.bin')
    return where,proof,file,len(ref)


def store(work,parent,key):
    if key==TRAIN[0]:
        for _ in read(work,key,READER,SPEAKER):
            pass
        print('ready',key,flush=True)
        return
    where,proof,file,n=parameters(work,parent,key)
    file.parent.mkdir(exist_ok=True,parents=True)
    meta=file.with_suffix('.json')
    if file.exists() and meta.exists():
        current=load(meta)
        assert current['source']==proof and current['hash']==digest(file)
        return
    import torch
    lengths=[]
    start=time.monotonic()
    target=file.with_suffix('.pending')
    with target.open('wb')as out:
        for i,(p,c)in enumerate(raw_frames(work,*where,14)):
            out.write(np.concatenate([p,c],1).astype('<f2').tobytes())
            lengths.append(len(p))
            if i%3000==0:
                print(key,i,round(time.monotonic()-start,2),flush=True)
    assert len(lengths)==n
    target.replace(file)
    save(meta,dict(source=proof,script=digest(Path(__file__)),lengths=lengths,
                   hash=digest(file),gpu=torch.cuda.get_device_name()))
    print('ready',key,len(lengths),round(time.monotonic()-start,2),flush=True)


def open_tracks(work,parent,key):
    if key==TRAIN[0]:
        yield from read(work,key,READER,SPEAKER)
        return
    _,proof,file,n=parameters(work,parent,key)
    obj=load(file.with_suffix('.json'))
    assert obj['source']==proof and obj['hash']==digest(file) and len(obj['lengths'])==n
    table=np.memmap(file,mode='r',dtype='<f2').reshape(-1,415)
    start=0
    for length in obj['lengths']:
        rows=table[start:start+length].astype('f')
        start+=length
        yield rows[:,:412],rows[:,412:]
    assert start==len(table)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    import torch
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.065)
    for key in (sys.argv[3:]or TRAIN):
        store(Path(sys.argv[1]),Path(sys.argv[2]),key)

