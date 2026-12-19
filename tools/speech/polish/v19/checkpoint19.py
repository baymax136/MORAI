"""Save a single research checkpoint and re-export it without the training data.

The inference streams are evidence.bin and voicing.bin. This optional file holds the
same numbers under their training names. Reversibility is checked against
the training checkpoints and against the deployed byte-plane stream.
"""
from pathlib import Path
import argparse,hashlib,json,sys,tempfile,zlib
from importlib.metadata import version
import numpy as np
from safetensors.numpy import load_file,save as encode

import export19
from field19 import digest,load,save
from bench19 import runtime
from weights19 import NAME,BUDGET,decode,arrays,unpack

HEADS=[('acoustic','dual17','reader'),
       ('context','linked3','head'),
       ('revision','blendrev','head'),
       ('concurrency','poly44','speaker'),
       ('separate','iso50','filter'),
       ('absence','absenceB','absence'),
       ('choice','choiceA','choice'),
       ('junction','pathfit/conference19-speech19/pathD','junction'),
       ('spoken','spokeA','update')]
FILE='MORAI-Polish-1.9.safetensors'
RECORD='training19.json'


def designs(tag=None):
    if tag is None:
        return HEADS
    if tag not in ('softC','softD','softE','softF','softG'):
        raise ValueError('Unregistered temporal training run')
    return [*HEADS,('voicing',tag,'voicing')]


def sha(blob):
    return hashlib.sha256(blob).hexdigest()


def round_trip(root,facade):
    folder=root/'model'
    cfg=load(folder/'generator.json')
    budget=load(root/'budget19.json')
    assert cfg['bytes']==budget['bytes']==BUDGET==sum(cfg['sizes'].values())
    assert cfg['checkpoint']==budget['checkpoint']
    for name,h in budget['files'].items():
        assert digest(folder/name)==h
    body,extra=decode((folder/NAME).read_bytes())
    params={**arrays(body),**unpack(extra)}
    assert list(params)==[k for k,_,_ in HEADS] and len(params)==9
    expected=2964786
    if 'voicing' in budget['tensors']:
        import voicelist19,voicing19
        stream=(folder/voicelist19.NAME).read_bytes()
        net=voicing19.network(stream,'cpu')
        params['voicing']={k:t.numpy() for k,t in net.state_dict().items()}
        expected+=voicelist19.COUNT
        assert len(stream)==voicelist19.COUNT*2
    assert set(params)==set(budget['tensors'])
    keys=set()
    for name,values in params.items():
        chunks=[]
        for k in sorted(values):
            key=name+'.'+k
            ref=facade[key]
            assert ref.dtype==np.dtype('<f2') and ref.shape==values[k].shape
            assert np.isfinite(ref).all() and ref.tobytes()==values[k].astype('<f2').tobytes()
            chunks.append(ref.tobytes())
            keys.add(key)
        assert sha(b''.join(chunks))==budget['tensors'][name]['hash']
    assert set(facade)==keys
    assert sum(v.size for v in facade.values())==expected
    return budget


def collect(work,root,lock,confirmation):
    stats={}
    combined={}
    record=load(confirmation)
    variant=record.get('voicing',{}).get('selected')
    for name,folder,tag in designs(variant):
        source=work/folder
        file=source/(tag+'.safetensors')
        meta=load(source/'train.json')
        assert meta['weights']==digest(file)
        group=load_file(str(file))
        assert sum(t.size for t in group.values())==meta['parameters']
        assert sha(encode(group))==meta['weights']
        for k,v in group.items():
            combined[name+'.'+k]=v
        if name=='junction':
            meta['localization']=load(root/'model/generator.json')['localization']
        stats[name]=meta
    assert not any(t in json.dumps(stats) for t in ('Users\\\\',':\\\\','<|asr_text|>'))
    budget=round_trip(root,combined)
    for tag in stats:
        assert budget['tensors'][tag]['checkpoint']==stats[tag]['weights']
    policy=load(lock)['policy']
    if variant:
        assert stats['voicing']['weights']==record['voicing']['trials'][variant]['weights']
    assert record['final']==digest(lock) and record['selected']==stats['junction']['weights']
    assert record['spoken']['weights']==stats['spoken']['weights']
    assert stats['spoken']['sources'][0]==stats['revision']['weights']
    assert policy['model']==budget['checkpoint'] and runtime(root)==policy['files']
    blob=encode(combined)
    path=root/FILE
    if path.exists():
        assert digest(path)==sha(blob)
    else:
        path.write_bytes(blob)
    round_trip(root,load_file(str(path)))
    trials={}
    for prefix,tags in [('choice','ABCD')]:
        candidates={}
        for tag in tags:
            meta=load(work/(prefix+tag)/'train.json')
            candidates[tag]=dict(score=meta['score'],selected=meta['selected'],settings=meta['training'],
                                 weights=meta['weights'],held=meta['history'][meta['selected']-1]['held'])
            assert meta['registry']==stats[prefix]['registry']
        assert max(candidates.values(),key=lambda z:z['score'])['weights']==stats[prefix]['weights']
        trials[prefix]=candidates
    trials['junction']=record['selection']
    trials['spoken']=record['spoken']
    if variant:
        trials['voicing']=record['voicing']
    versions={'python':sys.version.split()[0],'zlib':zlib.ZLIB_RUNTIME_VERSION}
    for package in ('numpy','torch','onnx','safetensors','pyarrow','scipy','soundfile'):
        versions[package]=version(package)
    import onnxruntime
    versions['onnxruntime']=onnxruntime.__version__
    save(root/RECORD,dict(edition='1.9',parent=export19.BASE,checkpoint=budget['checkpoint'],
         modelBytes=BUDGET,fp16=sum(z.size for z in combined.values()),tensorCount=len(combined),
         weights=digest(path),lock=digest(lock),confirmation=digest(confirmation),packs=stats,selection=trials,versions=versions,
         tool=digest(Path(__file__)),verified=dict(training=True,deployment=True,lossless=True)))
    print('OK training',digest(path),len(combined),len(blob),versions)


def restore(temp,parent,source):
    record=load(source/RECORD)
    file=source/FILE
    assert record['edition']=='1.9' and record['weights']==digest(file)
    values=load_file(str(file))
    with tempfile.TemporaryDirectory(dir=temp,prefix='roundtrip-') as directory:
        scratch=Path(directory)
        target=scratch/'recreated'
        heads=designs(record['packs'].get('voicing',{}).get('tag'))
        for name,folder,tag in heads:
            path=scratch/folder
            path.mkdir(parents=True)
            meta=record['packs'][name]
            save(path/'train.json',meta)
            blob=encode({k[len(name)+1:]:v for k,v in values.items() if k.startswith(name+'.')})
            assert sha(blob)==meta['weights']
            (path/(tag+'.safetensors')).write_bytes(blob)
        versions=[v for _,v,_ in heads]
        export19.build(scratch,parent,target,versions[:3],False,*versions[3:])
        budget=round_trip(target,values)
        assert budget['checkpoint']==record['checkpoint']
        assert budget==load(source/'budget19.json')
        if (source/'model').exists():
            assert runtime(target)==runtime(source)
            for file in ('local.py','verify19.py','model/generator.json','model/verify.py'):
                assert digest(target/file)==digest(source/file)
        print('OK replay',budget['checkpoint'],budget['bytes'],len(budget['tensors']))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    parser=argparse.ArgumentParser()
    parser.add_argument('task',choices=('save','verify'))
    for key in ('work','parent','release'):
        parser.add_argument(key,type=Path)
    parser.add_argument('--lock',type=Path)
    parser.add_argument('--confirmation',type=Path)
    a=parser.parse_args()
    if a.task=='save':
        collect(a.work,a.release,a.lock or a.work/'lockRelease.json',a.confirmation or a.work/'confirmation19.json')
    else:
        restore(a.work,a.parent,a.release)
