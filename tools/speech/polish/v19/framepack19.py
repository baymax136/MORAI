"""Lossless speech graph and fixed-schema FP16 refinements.

The original ONNX is reconstructed in memory, checked before use and never
written to a temporary file. Only dimensions supported by this runtime are
accepted. Stored and reconstructed graph hashes are independently verified.
"""
from pathlib import Path
import hashlib,math,struct,zlib
import numpy as np

GRAPH='listen.onnx.z'
BANK='refinement.bin'
SIZE=49323813
SHA='837c6f2f02b3e0dac5bad710cab4a70a0adc768d8f3529a6b2f65180070a7027'
MAGIC=b'MRS\x19'
HEAD=struct.Struct('<4sIII')
BUDGET=244927404
LIMIT=5321000
TURN={'small':(128,224,2,11),'basic':(144,256,3,11),'wide':(192,352,3,11)}
RANK=dict(features=282,hidden=96,layer=48,outputs=7)


def sha(buf):
    return hashlib.sha256(buf).hexdigest()


def decode(buf,*,size=SIZE,sha0=SHA,magic=MAGIC):
    if not size-LIMIT<=len(buf)<size:
        raise ValueError('Invalid speech graph size')
    marker,raw,z,checksum=HEAD.unpack_from(buf)
    if (marker!=magic or not 0<z<raw<=size or HEAD.size+z+size-raw!=len(buf)
            or zlib.crc32(memoryview(buf)[HEAD.size:])!=checksum):
        raise ValueError('Invalid speech graph index')
    start=HEAD.size+z
    stream=zlib.decompressobj()
    try:
        prefix=stream.decompress(memoryview(buf)[HEAD.size:start],raw+1)
    except zlib.error as exc:
        raise ValueError('Unreadable speech graph') from exc
    if not stream.eof or stream.unused_data or stream.unconsumed_tail or len(prefix)!=raw:
        raise ValueError('Incorrect speech graph length')
    out=prefix+buf[start:]
    if len(out)!=size or sha(out)!=sha0:
        raise ValueError('Incompatible speech graph')
    return out


def verified(root,config,key):
    size=config['sizes'][key]
    path=Path(root)/key
    if (not isinstance(size,int) or not 1<=size<=(SIZE if key==GRAPH else LIMIT) or
            path.stat().st_size!=size or config['sizes'][BANK]+config['sizes'][GRAPH]!=SIZE):
        raise ValueError('Invalid speech asset size')
    content=path.read_bytes()
    if len(content)!=size or sha(content)!=config['files'][key]:
        raise ValueError('Corrupt speech asset')
    return content


def graph(root,cfg):
    return decode(verified(root,cfg,GRAPH))


def plan_shapes(dim):
    from spans19 import FEATURES
    d,h,n,k=dim
    result={'mix':(3,768)}
    def linear(key,i,j=None):
        result[key+'.bias']=(i,)
        result[key+'.weight']=(i,j)if j else (i,)
    linear('input',d,768+FEATURES)
    linear('scale',d)
    for i in range(n):
        name=f'layers.{i}.'
        result[name+'bias.weight']=(162,8)
        linear(name+'triplet',d*3,d)
        linear(name+'out',d,d)
        linear(name+'inner',h,d)
        linear(name+'outer',d,h)
        linear(name+'n1',d)
        linear(name+'n2',d)
    linear('label',k,d)
    return result


def schema(spec):
    from timehead19 import CONFIG,shapes
    from timechoice19 import score_shapes
    if (not isinstance(spec,dict) or not spec or set(spec)-{'turn','dialog','fluent','timing','repeatTiming','candidate'}):
        raise ValueError('Unexpected speech extensions')
    for name in ('turn','dialog','fluent','timing','repeatTiming','candidate'):
        if name not in spec:continue
        fmt=spec[name]
        if name in ('turn','dialog','fluent') and isinstance(fmt,str) and fmt in TURN:
            dims=plan_shapes(TURN[fmt])
        elif name in ('timing','repeatTiming')and fmt=='clock-v1':
            dims=shapes(CONFIG)
        elif name=='candidate' and fmt=='lexical-v1':
            dims=score_shapes(RANK)
        else:
            raise ValueError('Unsupported speech head')
        yield name,dims


def unpack(buf,spec):
    weights={}
    offset=0
    for name,dims in schema(spec):
        tensors=weights[name]={}
        for key,shape in sorted(dims.items()):
            count=math.prod(shape)
            if offset+count*2>len(buf):
                raise ValueError('Short parameter stream')
            a=np.frombuffer(buf,'<f2',count,offset=offset).reshape(shape)
            if not np.isfinite(a).all():
                raise ValueError('Nonfinite speech weight')
            tensors[key]=a.astype('f')
            offset+=2*count
    if offset!=len(buf):
        raise ValueError('Unexpected speech parameters')
    return weights


def bind(editor):
    from spans19 import Span
    cfg=editor.config
    bank=verified(editor.folder,cfg,BANK)
    spec=cfg['refinements']
    values=unpack(bank,spec)
    for name in ('turn','dialog','fluent'):
        if name in values:
            editor.heads.text[name]=Span(values.pop(name),TURN[spec[name]])
    editor.clocks=values

