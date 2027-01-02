"""Cache frozen token features for ML experiments, local to WORK only."""
import sys,time
from pathlib import Path
from collections import defaultdict
import numpy as np
import torch
from field19 import load,save,digest
from spans19 import inputs,tags,FEATURES
from phonetic13 import Index
from backend16 import graph
from cuda16 import from_graph

CHUNK=768


@torch.inference_mode()
def encode(net,vocab,bucket,n,step=48):
    weights=np.empty((len(bucket),n,3,768),np.int8)
    scales=np.empty((len(bucket),n,3,1),np.float16)
    for i in range(0,len(bucket),step):
        seq=bucket[i:i+step]
        ids=[[2]+[vocab.get(c.lower(),1) for c in s]+[3]+[0]*(n-2-len(s)) for s,_,_ in seq]
        _,*layers=net(torch.tensor(ids,device='cuda'))
        x=torch.stack(layers,-2).float()
        scale=x.abs().amax(-1,keepdim=True).clamp_min(.001)/127
        weights[i:i+len(seq)]=(x/scale).round().clamp(-127,127).char().cpu().numpy()
        scales[i:i+len(seq)]=scale.half().cpu().numpy()
    assert np.isfinite(scales).all()
    return weights,scales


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
            boundaries=np.zeros((m,6 if kind=='context' else 5),np.int16)
            targets=np.zeros((m,2),np.int16)
            for b,(text,mode,at) in enumerate(part):
                f,r=inputs(text,index)
                length=len(text)+2
                features[b,:length]=f
                relation[b,:length,:length]=r
                targets[b]=(mode,length)
                roles[b,1:length-1]=tags(kind,text,mode,at)
                if mode:
                    boundaries[b]=np.asarray(at)+1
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
    folder=work/('text-'+kind)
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
              encode=digest(Path(__file__)),features=digest(Path(__file__).with_name('spans19.py')))
    for side in ['valid','train']:
        meta[side]=compile_split(cache,kind,index,side,pack[side],net,vocab)
    meta.update(seconds=round(time.perf_counter()-started,2),peakBytes=torch.cuda.max_memory_allocated())
    save(cache/'index.json',meta)


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3])
