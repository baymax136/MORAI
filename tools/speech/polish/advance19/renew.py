"""Exchange one FP16 span head in the existing bank, with no growth.

Only used when creating a new runtime. Model budgets include all twelve
binary assets and the same layout file as the previous release.
"""
import argparse
import json
from pathlib import Path
import shutil
import sys
import numpy as np

from field19 import fingerprint,load,save,digest
from framepack19 import BANK,schema,unpack,BUDGET,sha
from packtime19 import module

BASE='f392c1698b9b74bee5e9627cbccf48e8d5fafa7f21808663e73364f647c64372'
SIZE=244927404


def replace(folder,source,name):
    if not __debug__ or name not in ('turn','dialog'):
        raise ValueError('Only a checked planner may be replaced')
    budget=load(folder/'budget19.json')
    root=folder/'model'
    cfg=load(root/'generator.json')
    old=budget['tensors'][name]
    assert budget['checkpoint']==cfg['checkpoint']==fingerprint(cfg['files'])
    assert budget['files']==cfg['files'] and budget['sizes']==cfg['sizes']
    assert BUDGET==SIZE==cfg['bytes']==sum(cfg['sizes'].values())
    assert all((root/k).stat().st_size==n and digest(root/k)==cfg['files'][k] for k,n in cfg['sizes'].items())
    data=(root/BANK).read_bytes()
    spec=cfg['refinements']
    original=unpack(data,spec)
    shape,values,record=module(source,name)
    assert record['count']==old['count']==1015643 and record['size']==old['size']
    assert spec[name]==shape=='wide'
    train=load(source/'train.json')
    assert train['initial']==old['checkpoint'] and train['weights']==record['checkpoint']
    blob=b''.join(values[k].tobytes() for k in sorted(values))
    assert sha(blob)==record['hash']
    offset=0
    for k,dims in schema(spec):
        if k==name:
            assert {v:t.shape for v,t in values.items()}==dims
            break
        offset+=sum(2*int(np.prod(s)) for s in dims.values())
    else:
        raise ValueError('Missing head')
    end=offset+len(blob)
    assert sha(data[offset:end])==old['hash']
    new=data[:offset]+blob+data[end:]
    assert len(new)==len(data) and new!=data
    refreshed=unpack(new,spec)
    for group,vectors in refreshed.items():
        source0=values if group==name else original[group]
        assert all(np.array_equal(source0[k],v) for k,v in vectors.items())
    cfg['files'][BANK]=sha(new)
    cfg['checkpoint']=fingerprint(cfg['files'])
    budget['files']=cfg['files']
    budget['checkpoint']=cfg['checkpoint']
    budget['tensors'][name]=record
    wire=json.dumps(cfg,ensure_ascii=False,separators=(',',':')).encode('utf8')
    assert len(wire)==(root/'generator.json').stat().st_size==budget['metadata'][-1]
    (root/BANK).write_bytes(new)
    (root/'generator.json').write_bytes(wire)
    save(folder/'budget19.json',budget)
    assert fingerprint({f:digest(root/f)for f in cfg['files']})==cfg['checkpoint']
    return cfg['checkpoint']


def build(orig,dest,heads):
    base=orig.resolve(strict=True)
    dest=dest.resolve()
    if not __debug__ or dest.exists() or dest.is_relative_to(base):
        raise ValueError('Expected new directory')
    assert load(base/'budget19.json')['checkpoint']==BASE
    shutil.copytree(base,dest,ignore=shutil.ignore_patterns('__pycache__'))
    for name,source in heads.items():
        if source is not None:
            print(name,replace(dest,source,name),flush=True)
    assert load(base/'budget19.json')['checkpoint']==BASE


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('orig','dest'):p.add_argument(k,type=Path)
    for k in ('turn','dialog'):p.add_argument('--'+k,type=Path)
    a=p.parse_args()
    build(a.orig,a.dest,dict(turn=a.turn,dialog=a.dialog))
