"""Attach the early dual CTC reader, verifying every FP16 parameter and label."""
from pathlib import Path
from safetensors.numpy import load_file
import numpy as np
from field19 import load,digest,fingerprint
from sonicpack19 import SIZE,SHA,GRAPH,BANK,CODES,MAGIC,shapes,unpack
from framepack19 import sha

SOURCE='generate.onnx'


def bank(root,labels):
    from phoneread19 import CONFIG
    meta=load(root/'train.json')
    model=root/'early.safetensors'
    assert meta['config']==CONFIG and meta['weights']==digest(model)
    assert meta['source']['files']['labels.json']==digest(labels)
    codes=load(labels)['symbols']
    assert fingerprint(codes)==meta['source']['proof']['symbols'] and len(codes)==CODES
    inventory=codes.encode('utf-16-le')
    tensors=load_file(str(model))
    size=sum(z.size for z in tensors.values())
    assert shapes()=={k:v.shape for k,v in tensors.items()}
    assert size==meta['parameters'] and all(v.dtype==np.dtype('<f2')for v in tensors.values())
    weights=b''.join(tensors[k].tobytes()for k in sorted(tensors))
    buf=inventory+weights
    symbols,reading=unpack(buf)
    assert symbols=='_*'+codes and reading.keys()==tensors.keys()
    for key,v in reading.items():
        assert v.astype('<f2').tobytes()==tensors[key].tobytes()
    return buf,dict(size=len(weights),count=size,hash=sha(weights),checkpoint=meta['weights'],
                    selected=meta['selected'],inventory=dict(sha256=sha(inventory),bytes=len(inventory),count=CODES))


def coverage(folder,cfg,budget,root,early):
    from coverhead19 import CONFIG,FORMAT,NAME,SIZE,unpack
    assert not (folder/NAME).exists()
    meta=load(root/'train.json')
    source=root/'sources.json'
    assert meta['source']==digest(source)
    for key,value in meta['code'].items():
        assert digest(Path(__file__).with_name(key+'.py'))==value
    assert all(v['source']['model']==early['checkpoint'] for v in load(source).values())
    blob=root/'coverage.safetensors'
    assert meta['config']==CONFIG and meta['weights']==digest(blob)
    tensors=load_file(str(blob))
    assert all(v.dtype==np.dtype('<f2') for v in tensors.values())
    data=b''.join(tensors[k].tobytes() for k in sorted(tensors))
    restored=unpack(data)
    assert len(data)==SIZE==meta['params']*2 and restored.keys()==tensors.keys()
    for k,v in tensors.items():
        assert v.shape==restored[k].shape and np.array_equal(v,restored[k])
    (folder/NAME).write_bytes(data)
    cfg['coverage']=FORMAT
    cfg['sizes'][NAME]=SIZE
    cfg['files'][NAME]=sha(data)
    budget['tensors']['coverage']=dict(size=SIZE,count=meta['params'],hash=sha(data),
        checkpoint=meta['weights'],selected=meta['selected'])
    return SIZE


def merge(src,folder,cfg,budget,root,labels,cover=None):
    from packtime19 import encode
    assert digest(src/'model'/SOURCE)==cfg['files'][SOURCE]==SHA and cfg['sizes'][SOURCE]==SIZE
    assert not any((folder/name).exists()for name in (SOURCE,GRAPH,BANK))
    data,info=bank(root,labels)
    addon=coverage(folder,cfg,budget,cover,info) if cover else 0
    raw=(src/'model'/SOURCE).read_bytes()
    graph,encoding=encode(raw,len(data)+addon,size=SIZE,sha0=SHA,magic=MAGIC,graph=GRAPH)
    (folder/GRAPH).write_bytes(graph)
    (folder/BANK).write_bytes(data)
    cfg['acousticReader']='dual-ctc-early'
    for key in ('files','sizes'):
        del cfg[key][SOURCE]
        for name in (GRAPH,BANK):
            cfg[key][name]=digest(folder/name)if key=='files' else (folder/name).stat().st_size
        budget[key]=cfg[key]
    budget['tensors']['early']=info
    budget['generate']=encoding

