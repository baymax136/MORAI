"""Keep all 1.7 tensors and files byte-for-byte except the six optimized weight arrays."""
from pathlib import Path
from shutil import copyfile
import sys
import numpy as np
from safetensors.numpy import load_file,save_file
from bundle16 import sha,read,write

HERE=Path(__file__).resolve().parent
RUNTIME=('text17.py','span_text.py','spoken17.py','sound_text.py')


def build(work,old,out):
    if not __debug__:
        raise RuntimeError('Integrity checks require assertions')
    base,dest=old/'model',out/'model'
    assert base.resolve()!=dest.resolve()
    dest.mkdir(parents=True,exist_ok=True)
    cfg=read(base/'generator.json')
    assert cfg['bytes']==244927404 and cfg['version']=='1.7'
    for key,val in cfg['files'].items():
        assert sha(base/key)==val,key
    parent=old/'MORAI-Polish-1.7.safetensors'
    assert sha(parent)==cfg['checkpoint']
    params=load_file(parent)
    with np.load(base/'recovery.npz',allow_pickle=False) as before:
        assert set(before)==set(params)
        for k,v in params.items():
            assert np.array_equal(before[k],v) and v.dtype==np.float16
    stages=[]
    modified=[]
    for name,keys in [('width',('seam','length')),('rebuild',('rebuild',))]:
        info=read(work/f'train-{name}.json')
        f=work/(name+'.safetensors')
        assert info['weights']==sha(f) and info['parent']==cfg['checkpoint']
        part=load_file(f)
        assert set(part)=={k+'.'+s for k in keys for s in ('bias','weight')}
        for k,v in part.items():
            assert params[k].shape==v.shape and v.dtype==np.float16 and np.isfinite(v).all()
            if not np.array_equal(v,params[k]):
                modified.append(k)
            params[k]=v
        stages.append(info)
    for path in base.iterdir():
        if path.is_file() and path.name not in ('generator.json','recovery.npz','README.md','REPRODUCE.md','NOTICE.txt'):
            if not (dest/path.name).exists() or sha(dest/path.name)!=sha(path):
                copyfile(path,dest/path.name)
    for filename in RUNTIME:
        copyfile(HERE/filename,dest/filename)
    for filename in ('document17.py','verify.py','test_audio17.py'):
        body=(base/filename).read_text('utf8')
        assert 'from seventeenth import Editor' in body
        (dest/filename).write_text(body.replace('from seventeenth import Editor','from text17 import Editor'),'utf8')
    checkpoint=out/'MORAI-Polish-1.7-text.safetensors'
    save_file(params,str(checkpoint))
    np.savez(dest/'recovery.npz',**dict(sorted(params.items())))
    assert checkpoint.stat().st_size==parent.stat().st_size
    cfg['files']['recovery.npz']=sha(dest/'recovery.npz')
    cfg.update(parent=cfg['checkpoint'],checkpoint=sha(checkpoint),adaptation='text-reconstruction',
               variant='1.7-text')
    for name,size in cfg['sizes'].items():
        assert (dest/name).stat().st_size==size
    assert sum(cfg['sizes'].values())==cfg['bytes']
    assert 'generator.json' not in cfg['files']
    write(dest/'generator.json',cfg)
    write(out/'training-text.json',dict(device=stages[0]['device'],stages=stages,parent=cfg['parent'],
              sha256=cfg['checkpoint'],parameters=sum(t.size for t in params.values()),updated=modified,
              optimized=sum(params[k].size for k in modified),modelBytes=cfg['bytes'],limit=cfg['bytes']))
    print(cfg['checkpoint'],cfg['bytes'],modified)


if __name__=='__main__':
    build(*map(Path,sys.argv[1:]))
