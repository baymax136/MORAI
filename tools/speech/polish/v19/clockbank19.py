"""Write frozen word and clock probabilities for detector training and diagnostics.

Capture, supervision and deployment live in separate modules. This recorder
accepts only the audio tower and previously decoded hypotheses as inputs.
Versions of the first draft with a short loss are training supplements.
Clock calibration and all detector fitting are train-split operations only.
"""
from pathlib import Path
from dataclasses import dataclass
from collections import Counter
from time import monotonic
import argparse,random,re
import torch
import numpy as np
from field19 import data,save,load,letters,fingerprint,digest
from frames19 import read_frames
from pathdata19 import material,TRAIN
from teacher19 import inspect,Evidence,WIDTH,CHANNELS,ROLES
from relisten19 import Likelihood
from audio18 import WEIGHTS

SEED=190281
DTYPE=np.dtype([('ids','<i4',WIDTH),('scores','<f2',WIDTH),
                ('peaks','<f2',(len(ROLES),CHANNELS)),('cost','<f2'),('entropy','<f2')])
MODULES=('teacher19','clockbank19','relisten19','encoder19')
SUPPORTED=re.compile(r'^[一-鿿，、。！？：；,.!?…~“”\-\s]{5,155}$')


def version():
    return {k:digest(Path(__file__).with_name(k+'.py'))for k in MODULES}


@dataclass(frozen=True)
class Draft:
    row:int
    view:int
    text:str
    phase:str
    removed:tuple=()


def variant(text,seed):
    """A short deletion inside a run of Han characters, blind to the transcript."""
    rng=random.Random(SEED+int(seed[:12],16))
    width=rng.choice((1,1,2,2,2,2,3,3,4,5))
    starts=[k for k in range(0,len(text)-width+1)
            if re.fullmatch('[一-鿿]+',text[k:k+width])
            and 1<=len(letters(text[:k])) and 1<=len(letters(text[k+width:]))]
    if len(starts)<5:
        return
    start=rng.choice(starts)
    proposal=text[:start]+text[start+width:]
    info=len(letters(text[:start])),text[start:start+width]
    return proposal,info


def assigned(work,parent,key):
    """Only use the original control view for the held-out training dates."""
    where,items,observed,roles,proof=material(work,parent,key)
    rows=[]
    for i,(z,drafts,role)in enumerate(zip(items,observed,roles,strict=True)):
        if role!='train' and key!='conference19':
            continue
        same=set()
        for j,text in enumerate(drafts):
            t=letters(text)
            if j and (role!='train' or t in same or key=='aishelltrain'):
                continue
            same.add(t)
            if not SUPPORTED.fullmatch(text) or not 5<=len(t)<=105:
                continue
            rows.append(Draft(i,j,text,role))
            if role=='train' and not j and int(z['sha256'][-2:],16)<(62 if key=='aishelltrain'else 152):
                extra=variant(text,z['sha256'])
                if extra:
                    rows.append(Draft(i,-1,extra[0],role,extra[1]))
    return where,rows,proof


def lines(codec,rows):
    for pos,row in enumerate(rows):
        idx=codec.encode(row.text)
        if len(idx)>180:
            continue
        tokens=tuple(codec.piece(i)for i in idx)
        if ''.join(tokens)!=row.text:
            continue
        yield pos,tokens+('',)


def header(where,rows,source,batch):
    folder,key=where
    layer=load(folder/'layers'/(key+'.json'))
    signed=fingerprint([(v.row,v.view,v.text,v.phase,v.removed)for v in rows])
    return dict(source=source,inputs=signed,features=layer['hash'],asr=WEIGHTS,scripts=version(),
                precision='float16',dtype=repr(DTYPE.descr),batch=batch,gpu=torch.cuda.get_device_name())


def write(net,path,where,rows,source,batch=9):
    key=header(where,rows,source,batch)
    spec=path.with_suffix('.json')
    if path.is_file() and spec.is_file():
        f=load(spec)
        assert f['config']==key and digest(path)==f['hash']
        print('cached',path.name,len(f['index']),flush=True)
        return
    path.parent.mkdir(exist_ok=True,parents=True)
    levels,items=read_frames(*where)
    assert levels[-1]==24
    records=[]
    accepted=list(lines(net.tokenizer,rows))
    # Keep events from an utterance together in the work queue. Length sort
    # only within a small range to constrain disk traffic on large corpora.
    count=Counter()
    total=0
    start=monotonic()
    pending=path.with_suffix('.tmp')
    print('begin',path.name,len(accepted),len(rows),flush=True)
    with torch.inference_mode(),pending.open('wb')as stream:
        for j in range(0,len(accepted),batch*32):
            block=accepted[j:j+batch*32]
            block.sort(key=lambda p:len(items[rows[p[0]].row][1])+len(p[1]))
            for h in range(0,len(block),batch):
                subset=block[h:h+batch]
                waves={}
                texts=[]
                group=[]
                for pos,_ in subset:
                    row=rows[pos]
                    if row.row not in waves:
                        waves[row.row]=torch.tensor(items[row.row][1][:,-1:].copy(),device=net.device)
                    group.append(waves[row.row])
                    texts.append(row.text)
                obs=inspect(net,group,texts)
                if not j and not h:
                    base=net.evaluate(group,texts)
                    assert np.max(np.abs([u.total-v for u,v in zip(obs,base)]))<.003
                for (p,tokens),ev in zip(subset,obs,strict=True):
                    assert ev.tokens==tokens
                    value=np.empty(len(tokens),dtype=DTYPE)
                    value['ids']=ev.ids
                    value['scores']=ev.scores
                    value['peaks']=ev.peaks
                    value['cost']=ev.costs
                    value['entropy']=ev.entropy
                    assert np.all(np.isfinite(value['peaks']))
                    stream.write(value.tobytes())
                    records.append([p,len(value),ev.frames])
                    total+=len(tokens)
                    kind='augmented' if rows[p].removed else rows[p].phase
                    count[kind]+=1
            if j%(batch*32*4)==0:
                print(path.name,len(records),total,round(monotonic()-start,2),torch.cuda.max_memory_allocated(),flush=True)
    assert len(records)==len(accepted) and pending.stat().st_size==total*DTYPE.itemsize
    pending.replace(path)
    info=dict(config=key,index=records,hash=digest(path),tokens=total,size=path.stat().st_size,counts=dict(count))
    save(spec,info)
    print('end',path.name,len(records),dict(count),total,round(monotonic()-start,1),flush=True)


def read(codec,path,where,rows,source,check=True):
    spec=load(path.with_suffix('.json'))
    assert spec['config']==header(where,rows,source,spec['config']['batch'])
    assert path.stat().st_size==spec['tokens']*DTYPE.itemsize
    if check:
        assert digest(path)==spec['hash']
    index=dict(lines(codec,rows))
    assert len(index)==len(spec['index'])
    a=np.memmap(path,dtype=DTYPE,mode='r')
    offset=0
    for p,n,frames in spec['index']:
        xx=a[offset:offset+n]
        tokens=index.pop(p)
        assert len(tokens)==n
        yield rows[p],Evidence(tokens,xx['ids'],xx['scores'].astype('f'),xx['peaks'].astype('f'),
                              xx['cost'].astype('f'),xx['entropy'].astype('f'),frames)
        offset+=n
    assert offset==len(a) and not index


def run(args):
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(args.memory)
    model=Likelihood(args.parent.parent/'sayit')
    for tag in args.panels:
        write(model,args.work/'token-clocks'/(tag+'.bin'),*assigned(args.work,args.parent,tag),args.batch)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Validation required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('panels',nargs='+',choices=TRAIN)
    p.add_argument('--memory',type=float,default=.33)
    p.add_argument('--batch',type=int,default=9)
    run(p.parse_args())
