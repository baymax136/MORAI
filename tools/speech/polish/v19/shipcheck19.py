"""Rebuild all 18 trained additions from one optional offline checkpoint.

Only the recognition alphabet is exported from the label inventory. No
waveform, transcript, per-record alignment or multipass cache is required.
"""
from pathlib import Path
import argparse,hashlib,sys,json,shutil,tempfile
import numpy as np
from safetensors.numpy import load_file,save as encode

from field19 import digest,load,save,fingerprint
from bench19 import runtime
import checkpoint19 as first
import export19
from compose19 import stage,SRC

FILE=first.FILE
RECORD=first.RECORD
PARENT='48ef995e0b4e8dc361eb3108df6d19b1f6da4c1cc1d99df35fba0786791f250a'
HEADS=dict(turn=('editheadB','head'),dialog=('editheadC','head'),fluent=('flowHeadB','head'),
           timing=('timeB','clock'),repeatTiming=('timeC','clock'),candidate=('timeScoreA','score'),
           early=('earlyA','early'),coverage=('coveE','coverage'))


def read_model(root):
    p=root/'model'
    cfg=load(p/'generator.json')
    meta=load(root/'budget19.json')
    assert meta['previousCheckpoint']==PARENT and meta['parent']==export19.BASE
    assert cfg['sizes']==meta['sizes'] and cfg['files']==meta['files']
    assert cfg['checkpoint']==meta['checkpoint']==fingerprint(meta['files'])
    assert sum(cfg['sizes'].values())==cfg['bytes']==meta['bytes']==244927404
    for file,n in meta['sizes'].items():
        assert (p/file).stat().st_size==n
    for file,value in meta['files'].items():
        assert digest(p/file)==value
    return meta


def take(values,name):
    return {k[len(name)+1:]:v for k,v in values.items() if k.startswith(name+'.')}


def verify(meta,record,values):
    assert len(meta['tensors'])==18 and set(meta['tensors'])==set(record['packs'])
    assert record['modelBytes']==meta['bytes'] and record['checkpoint']==meta['checkpoint']
    assert len(values)==record['tensorCount']
    assert sum(v.size for v in values.values())==record['fp16']
    assert set(k.split('.')[0] for k in values)==set(meta['tensors'])
    for name,info in meta['tensors'].items():
        z=take(values,name)
        assert z and all(v.dtype==np.dtype('<f2') and np.isfinite(v).all() for v in z.values())
        assert sum(v.size for v in z.values())==info['count']
        assert first.sha(encode(z))==record['packs'][name]['weights']==info['checkpoint']
        assert first.sha(b''.join(v.tobytes()for k,v in sorted(z.items())))==info['hash']
    codes=record['symbols']
    assert fingerprint(codes)==record['packs']['early']['source']['proof']['symbols']
    assert first.sha(codes.encode('utf-16-le'))==meta['tensors']['early']['inventory']['sha256']


def write(work,root,output):
    base=work/'releaseCore'
    original=load(base/RECORD)
    assert original['checkpoint']==PARENT and original['weights']==digest(base/FILE)
    values=load_file(str(base/FILE))
    first.round_trip(base,values)
    meta=read_model(root)
    addons={}
    for name,(tag,file) in HEADS.items():
        path=work/tag
        addons[name]=train=load(path/'train.json')
        weights=path/(file+'.safetensors')
        assert digest(weights)==train['weights']
        for k,v in load_file(str(weights)).items():
            values[name+'.'+k]=v
    labels=work/'phones1014/labels.json'
    assert digest(labels)==addons['early']['source']['files']['labels.json']
    codes=load(labels)['symbols']
    trace=work/'coveE/sources.json'
    assert digest(trace)==addons['coverage']['source']
    blob=encode(values)
    record=dict(original,checkpoint=meta['checkpoint'],baseWeights=original['weights'],
                packs=dict(original['packs'],**addons),fp16=sum(z.size for z in values.values()),
                tensorCount=len(values),weights=first.sha(blob),tool=digest(Path(__file__)),
                baseTool=original['tool'],files=runtime(root),symbols=codes,coverageTrace=load(trace),
                frontend={f:digest(root/f)for f in ('local.py','verify19.py','model/verify.py',
                           'model/generator.json','MORAI-Polish.cmd','Preview.cs')})
    assert not any(t in json.dumps(record)for t in ('Users\\\\',':\\\\','<|asr_text|>'))
    verify(meta,record,values)
    output.mkdir(parents=True,exist_ok=False)
    (output/FILE).write_bytes(blob)
    save(output/RECORD,record)
    shutil.copyfile(root/'budget19.json',output/'budget19.json')
    verify(meta,load(output/RECORD),load_file(str(output/FILE)))
    print('saved',len(blob),record['weights'],record['tensorCount'],record['fp16'],flush=True)


def rebuild(work,parent,source,destination):
    record=load(source/RECORD)
    weights=source/FILE
    assert record['weights']==digest(weights) and record['edition']=='1.9'
    values=load_file(str(weights))
    meta=load(source/'budget19.json')
    verify(meta,record,values)
    heads=first.designs(record['packs']['voicing']['tag'])
    base={k:v for k,v in values.items() if k.split('.')[0] not in HEADS}
    assert first.sha(encode(base))==record['baseWeights']
    with tempfile.TemporaryDirectory(dir=work,prefix='rebuild19-') as temp:
        temp=Path(temp)
        core=temp/'reference'
        for name,folder,tag in heads:
            path=temp/folder
            path.mkdir(parents=True)
            save(path/'train.json',record['packs'][name])
            (path/(tag+'.safetensors')).write_bytes(encode(take(base,name)))
        versions=[v for _,v,_ in heads]
        export19.build(temp,parent,core,versions[:3],False,*versions[3:])
        assert first.round_trip(core,base)['checkpoint']==PARENT
        for name in ('Preview.cs','MORAI-Polish.cmd'):
            shutil.copyfile(SRC/name,core/name)
        labels=temp/'symbols.json'
        save(labels,dict(symbols=record['symbols']))
        paths={}
        for name,(folder,tag) in HEADS.items():
            path=temp/folder
            path.mkdir()
            train=record['packs'][name]
            if name=='early':
                # The original hash covers the training alignments too. For
                # replay only, make a reduced input after checking both symbol
                # digests against training and the deployed UTF-16 inventory.
                import copy
                train=copy.deepcopy(train)
                train['source']['files']['labels.json']=digest(labels)
            if name=='coverage':
                save(path/'sources.json',record['coverageTrace'])
                assert digest(path/'sources.json')==train['source']
            save(path/'train.json',train)
            (path/(tag+'.safetensors')).write_bytes(encode(take(values,name)))
            paths[name]=path
        paths['early']=[paths['early'],labels,paths.pop('coverage')]
        home=temp/'build'
        stage(core,home,False,paths)
        assert read_model(home)==meta
        assert record['files']==runtime(home)
        for file,h in record['frontend'].items():
            assert digest(home/file)==h,file
        if destination is not None:
            if destination.exists():raise FileExistsError(destination)
            shutil.copytree(home,destination)
        print('verified',meta['checkpoint'],record['files'],meta['bytes'],len(meta['tensors']),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('command',choices=['save','verify','build'])
    p.add_argument('work',type=Path)
    p.add_argument('model',type=Path,help='1.9 release for save, original 1.8 installation for verify/build')
    p.add_argument('training',type=Path)
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    if (a.command=='build')!=(a.output is not None):p.error('Only build requires --output')
    if a.command=='save':write(a.work,a.model,a.training)
    else:rebuild(a.work,a.model,a.training,a.output)
