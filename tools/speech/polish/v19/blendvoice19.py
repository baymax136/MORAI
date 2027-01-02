"""Same-architecture checkpoint averaging. No evaluation audio in the search.

Limit drift by retaining at least half of the teacher. Measure the original
occurrence-level average precision on the untouched validation days at
the precision used in the deployed stream. The selected model gets a
separate whole-pipeline trial on earlier development recordings.
"""
from pathlib import Path
import argparse,random,time,hashlib
import torch
import numpy as np
from safetensors.numpy import load_file,save as encode
from field19 import digest,load,save
from voicedata19 import locations
from voicefit19 import examples,evaluate
from voicing19 import Voicing

PARENTS=('softC','softE','softF')
GRID=[(8-i-j,i,j)for i in range(5)for j in range(5-i)if i+j]


def read(work):
    docs=[load(work/k/'train.json')for k in PARENTS]
    weights=[]
    for name,doc in zip(PARENTS,docs,strict=True):
        path=work/name/'voicing.safetensors'
        assert doc['tag']==name and doc['complete'] and doc['weights']==digest(path)
        assert all(doc[k]==docs[0][k] for k in ('features','levels','source','parameters','counts'))
        if name!=PARENTS[0]:
            assert doc['parent']==docs[0]['weights']
        weights.append(load_file(str(path)))
    assert set(weights[0])==set(weights[1])==set(weights[2])
    return docs,weights


def average(weights,steps):
    assert tuple(steps) in GRID and sum(steps)==8
    return {k:(sum(x[k].astype('float32')*n for x,n in zip(weights,steps,strict=True))/8).astype('<f2')
            for k in sorted(weights[0])}


def verify(work):
    logs,values=read(work)
    info=load(work/'softG/train.json')
    assert info['tag']=='softG' and info['complete'] and len(info['history'])==len(GRID)
    assert info['parents']=={k:z['weights']for k,z in zip(PARENTS,logs,strict=True)}
    assert all(info[k]==logs[0][k]for k in ('features','levels','source','parameters','counts'))
    for k,h in info['code'].items():
        assert h==digest(Path(__file__).with_name(k+'.py'))
    for i,(row,p) in enumerate(zip(info['history'],GRID,strict=True),1):
        assert row['epoch']==i and row['fractions']==list(p)
        assert row['hash']==hashlib.sha256(encode(average(values,p))).hexdigest()
        assert row['missing']==26 and row['n']==8146
    best=max(info['history'],key=lambda z:z['ap'])
    assert info['selected']==best['epoch'] and info['best']==best['ap']
    assert best['hash']==info['weights']==digest(work/'softG/voicing.safetensors')
    return info,best


def run(work,parent):
    folder=work/'softG'
    if (folder/'train.json').is_file():
        verify(work)
        return
    folder.mkdir(exist_ok=True)
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.27)
    logs,values=read(work)
    records,meta=locations(work,parent)
    assert meta['totals']==logs[0]['counts']
    parts=examples(work,records,check=False)
    model=Voicing().cuda().eval()
    history=[]
    begin=time.monotonic()
    for i,steps in enumerate(GRID,1):
        params=average(values,steps)
        model.load_state_dict({k:torch.from_numpy(t)for k,t in params.items()},strict=True)
        report=evaluate(model,parts,random.Random(0))
        row=dict(epoch=i,fractions=steps,hash=hashlib.sha256(encode(params)).hexdigest(),**report)
        history.append(row)
        print(i,steps,row['ap'],row['at']['95']['recalled'],round(time.monotonic()-begin,2),flush=True)
    best=max(history,key=lambda z:z['ap'])
    blob=encode(average(values,best['fractions']))
    (folder/'voicing.safetensors').write_bytes(blob)
    code={s:digest(Path(__file__).with_name(s+'.py'))for s in
          ('voicing19','voicelist19','voicedata19','voicefit19','blendvoice19')}
    base={k:logs[0][k]for k in ('features','levels','source','parameters','counts')}
    save(folder/'train.json',dict(**base,tag='softG',weights=best['hash'],selected=best['epoch'],
            history=history,best=best['ap'],selection='validation temporal AP, eighths in C,E,F order',
            code=code,system=[torch.__version__,torch.cuda.get_device_name()],complete=True,
            parents={k:z['weights']for k,z in zip(PARENTS,logs,strict=True)}))
    print('selected',verify(work)[1]['fractions'])


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    run(**vars(p.parse_args()))
