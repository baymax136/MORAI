"""Cache repair labels and frozen token features for the two isolated folds."""
import sys,time
from pathlib import Path
from collections import defaultdict
import numpy as np
import torch
from field19 import load,save,digest
from spans19 import inputs,FEATURES
from embed19 import encode,CHUNK
from turnaudit19 import audit
from phonetic13 import Index
from backend16 import graph
from cuda16 import from_graph

def compile_split(cache,kind,index,side,rows,net,vocab):
    groups=defaultdict(list)
    for row in rows:
        groups[4*((len(row[0])+5)//4)].append(row)
    start=time.time()
    entries=[]
    count=0
    for n,bucket in sorted(groups.items()):
        for i in range(0,len(bucket),CHUNK):
            part=bucket[i:i+CHUNK]
            m=len(part)
            features=np.zeros((m,n,FEATURES),np.float16)
            relation=np.zeros((m,n,n),np.uint8)
            roles=np.full((m,n),-100,np.int16)
            boundaries=np.zeros((m,0),np.int16)
            targets=np.zeros((m,2),np.int16)
            for b,(text,mode,at) in enumerate(part):
                f,r=inputs(text,index)
                length=len(text)+2
                features[b,:length]=f
                relation[b,:length,:length]=r
                targets[b]=(mode,length)
                roles[b,1:length-1]=at
            states,scales=encode(net,vocab,part,n)
            file=cache/f'{side}-{n:02d}-{i}.npz'
            np.savez(file,states=states,scales=scales,features=features,relation=relation,
                     roles=roles,boundaries=boundaries,targets=targets)
            count+=len(part)
            entries.append(dict(path=file.name,n=n,size=m,sha=digest(file)))
            if len(entries)%10==1:
                print(side,count,n,round(time.time()-start,1),flush=True)
    print('done',side,count,round(time.time()-start,1),flush=True)
    assert count==len(rows)
    return entries


def build(work,parent,kind):
    started=time.perf_counter()
    torch.set_num_threads(3)
    root=parent/'model'
    folder=work/kind
    assert load(folder/'isolation.json')==audit(work,parent,folder)
    torch.cuda.set_per_process_memory_fraction(.12)
    registry=load(folder/'manifest.json')
    assert registry['sha']==digest(folder/'examples.json')
    pack=load(folder/'examples.json')
    cache=folder/'embeddings'
    cache.mkdir(exist_ok=True)
    index=Index(root/'readings.gz')
    cfg=load(root/'generator.json')
    vocab=load(root/'characters.json')
    net=from_graph(*graph(root,cfg),len(vocab))
    meta=dict(source=registry['sha'],model=digest(root/'context.onnx.z'),device=torch.cuda.get_device_name(),
              encode=digest(Path(__file__)),frozen=digest(Path(__file__).with_name("embed19.py")),features=digest(Path(__file__).with_name('spans19.py')))
    for side in ['valid','train']:
        meta[side]=compile_split(cache,kind,index,side,pack[side],net,vocab)
    meta.update(seconds=round(time.perf_counter()-started,2),peakBytes=torch.cuda.max_memory_allocated())
    save(cache/'index.json',meta)


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
