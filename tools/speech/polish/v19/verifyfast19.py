"""Reproduce accelerator checks without needing any evaluation recordings."""
from pathlib import Path
import argparse,os,sys
import numpy as np


def same(a,b):
    assert len(a)==len(b) and all(np.array_equal(u,v)for u,v in zip(a,b))
    return sum(int(u.size)for u in a)


def cpu(editor):
    import precompute19
    assert editor.precomputed=='disabled'
    old=[editor.fast.session,editor.fast.anchor]
    os.environ.pop('MORAI_POLISH_PRECOMPUTE')
    assert precompute19.setup(editor)=='verified'
    new=[editor.fast.session,editor.fast.anchor]
    lengths=[1,2,3,4,5,7,8,9,11,13,16,19,22,25,30,32,41,60,71,91,96,112,155,191]
    rng=np.random.default_rng(885)
    numbers=count=0
    for j in range(64):
        n=lengths[j%len(lengths)]
        size=(1 if j<48 else j%3+1,n)
        feeds={'ids':rng.integers(0,2200,size,dtype=np.int64),'marks':rng.integers(0,4,size,dtype=np.int64)}
        for a,b in zip(old,new,strict=True):
            assert a is not b
            numbers+=same(a.run(None,feeds),b.run(None,feeds))
            count+=1
    return dict(pairs=count,scalars=numbers)


def cuda(editor):
    import replay19,torch
    model=editor.semantic.load().provider
    assert model.device=='cuda' and isinstance(model,replay19.Reuse)
    rng=np.random.default_rng(74198)
    count=numbers=0
    for batch in (1,2,4,8):
        for n in (2,5,13,16,17,18,21,24,27,29,32,36,41,45,48,49,50,61,80,96):
            for t in range(6 if batch==1 else 1):
                ids=rng.integers(1,7374,size=(batch,n),dtype=np.int64)
                ids[:,0],ids[:,-1]=2,3
                if n>=5 and t%2:
                    ids[:,n//2+1:]=0
                    ids[:,n//2]=3
                old=model.engine.run(ids)
                with replay19.request():
                    new=model.run(ids)
                    numbers+=same(old,new)
                    new[0].fill(0.)
                    if batch==1:
                        same(old,model.run(ids))
                assert replay19._ACTIVE.get() is None
                count+=1
    assert model.reused==120 and model.replays>0 and model.replay and 10<=len(model.graphs)<=20
    try:
        with replay19.request():
            model.run(np.array([[2,3]],dtype=np.int64))
            raise ArithmeticError()
    except ArithmeticError:
        pass
    assert replay19._ACTIVE.get() is None
    for g in model.graphs.values():
        g.stream.synchronize()
        assert not g.ids.count_nonzero().item() and all(not t.count_nonzero().item()for t in g.values)
    return dict(pairs=count,scalars=numbers,graphs=len(model.graphs),replays=model.replays,
                memoized=model.reused,reservedBytes=torch.cuda.max_memory_reserved(),checkedCleanup=True)


def main(root,backend):
    os.environ['MORAI_POLISH_PRECOMPUTE']='0'
    os.environ.pop('MORAI_POLISH_REUSE',None)
    os.environ.pop('MORAI_POLISH_REPLAY',None)
    root=root.resolve(strict=True)
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor
    editor=Editor(root/'model',threads=4,backend=backend)
    editor.warm()
    print('cpu',cpu(editor),flush=True)
    if backend=='cuda':
        print('cuda',cuda(editor),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Enable assertions')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('--backend',choices=('cpu','cuda'),default='cuda')
    main(**vars(p.parse_args()))

