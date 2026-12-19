"""Build only the 1.8 deployment artifact. No historical model is modified."""
from pathlib import Path
import sys
import numpy as np
from shutil import copyfile
from safetensors.numpy import load_file
from bundle16 import sha,read,write

HERE=Path(__file__).resolve().parent
SIZE=244927404
SCRIPTS=('refined17.py','dialogue17.py','explicit_release.py','transfer17.py','release17.py')


def export(work,base,out):
    old=base/'model'
    model=out/'model'
    assert model.resolve()!=old.resolve()
    cfg=read(old/'generator.json')
    info=read(work/'train18.json')
    weights=work/'head18.safetensors'
    new=load_file(weights)
    assert cfg['checkpoint']==info['parent'] and info['weights']==sha(weights)
    assert cfg['bytes']==SIZE and cfg['version']=='1.7'
    assert all(sha(old/p)==v for p,v in cfg['files'].items())
    assert info['kept']==152 and info['judge']==40
    with np.load(old/'recovery.npz',allow_pickle=False) as orig:
        assert set(new)==set(orig)
        for k,a in new.items():
            assert a.shape==orig[k].shape and a.dtype==orig[k].dtype==np.float16 and np.isfinite(a).all()
            if k.split('.')[0] not in ('intent','join','width'):
                assert np.array_equal(a,orig[k])
    assert sum(v.size for v in new.values())==info['parameters']==1626126
    model.mkdir(exist_ok=True,parents=True)
    for p in old.iterdir():
        if not p.is_file() or p.name in ('recovery.npz','generator.json','NOTICE.txt','README.md','REPRODUCE.md'):
            continue
        target=model/p.name
        if p.name in ('text17.py','verify.py','recovery16.py','document17.py','test_audio17.py'):
            content=p.read_text('utf8')
            if p.name=='recovery16.py':
                # Last 40 rows are now exclusively for the 4-way contextual judge.
                before="m=gelu(self.linear(np.concatenate([a,b,a*b],-1),'join'))"
                assert content.count(before)==1
                content=content.replace(before,before+"\n        m[:,152:]=0")
            else:
                content=content.replace("'1.7-text'","'1.8'").replace("'1.7'","'1.8'").replace('Expected MORAI-Polish 1.7','Expected MORAI-Polish 1.8')
                if p.name=='verify.py':
                    content=content.replace('from text17 import Editor','from polish18 import Editor')
            target.write_text(content,'utf8')
        elif not target.exists() or sha(p)!=sha(target):
            copyfile(p,target)
    for name in SCRIPTS:
        copyfile(base/name,model/name)
    for name in ('context18.py','judge18.py'):
        copyfile(HERE/name,model/name)
    for name in ('polish18.py','revision18.py','audio18.py'):
        copyfile(HERE/name,out/name)
    copyfile(weights,out/'MORAI-Polish-1.8.safetensors')
    np.savez(model/'recovery.npz',**dict(sorted(new.items())))
    cfg.update(version='1.8',variant='1.8',adaptation='contextual-candidate-verification',
               parent=cfg['checkpoint'],checkpoint=sha(weights),retainedUnits=152)
    cfg['files']['recovery.npz']=sha(model/'recovery.npz')
    assert all((model/k).stat().st_size==size for k,size in cfg['sizes'].items())
    assert sum(cfg['sizes'].values())==SIZE
    write(model/'generator.json',cfg)
    write(out/'training18.json',dict(info,modelBytes=SIZE,arrays=sorted(new),limit=SIZE))
    print('checked',cfg['checkpoint'],SIZE)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    export(*map(Path,sys.argv[1:]))

