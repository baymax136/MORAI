"""Build a verified inference directory from 1.6, with one combined FP16 head."""
import hashlib
import json
from pathlib import Path
import shutil
import sys

import numpy as np
from safetensors.numpy import load_file, save_file

HERE = Path(__file__).resolve().parent
RUNTIME = ('recovery17.py','audio17.py','seventeenth.py','document17.py','wave17.py')


def read(path):
    return json.loads(path.read_text('utf8'))


def write(path,obj):
    path.write_text(json.dumps(obj,ensure_ascii=False,indent=2)+'\n','utf8')


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def freeze(w, old, output, dev=False):
    assets = old/'model'
    dest = output/'model'
    cfg = read(assets/'generator.json')
    assert cfg['version']=='1.6' and cfg['bytes']==245416096
    for f,code in cfg['files'].items():
        assert sha(assets/f)==code,f
    parent = old/'MORAI-Polish-1.6.safetensors'
    assert sha(parent)==cfg['checkpoint']
    stages = [read(w/'general17.json')]
    if not dev:
        stages.append(read(w/'speech17.json'))
        assert stages[1]['parent']==stages[0]['sha256']
    stage=stages[-1]
    head=w/(stage['stage']+'.safetensors')
    assert sha(head)==stage['sha256'] and stage['base']==cfg['checkpoint']
    dest.mkdir(exist_ok=True,parents=True)
    for path in assets.iterdir():
        if path.name in ('verify.py','NOTICE.txt','README.md','generator.json','recovery.npz'):
            continue
        if path.is_file() and not (dest/path.name).exists():
            shutil.copyfile(path,dest/path.name)
    for name in RUNTIME:
        shutil.copyfile(HERE/name,dest/name)
    shutil.copyfile(HERE.parent/'v16/verify.py',dest/'contract16.py')
    shutil.copyfile(HERE/'verify17.py',dest/'verify.py')
    shutil.copyfile(HERE/'test_audio17.py',dest/'test_audio17.py')
    shared=load_file(parent)
    new=load_file(head)
    assert not shared.keys() & new.keys()
    # Quantize only once, after selecting the checkpoint. CPU inference
    # expands this small part to FP32. No second encoder or ASR is packaged.
    params={k:v.astype('<f2') for k,v in sorted({**shared,**new}.items())}
    assert all(np.isfinite(t).all() for t in params.values())
    checkpoint=output/'MORAI-Polish-1.7.safetensors'
    save_file(params,str(checkpoint))
    name='recovery.npz'
    np.savez(dest/name,**params)
    cfg['files'][name]=sha(dest/name)
    cfg['sizes'][name]=(dest/name).stat().st_size
    bound=cfg['bytes']
    cfg.update(version='1.7',parent=cfg['checkpoint'],checkpoint=sha(checkpoint),adaptation='span-preference',
               bytes=sum(cfg['sizes'].values()))
    assert cfg['bytes']<=bound
    for f,code in cfg['files'].items():
        assert sha(dest/f)==code,f
    write(dest/'generator.json',cfg)
    write(output/'training.json',dict(stages=stages,selected=stage['stage'],epoch=stage['selected'],
                                      sha256=cfg['checkpoint'],parameters=sum(x.size for x in params.values()),
                                      storage='fp16',modelBytes=cfg['bytes'],limit=bound))
    print(cfg['bytes'],cfg['checkpoint'],stage['stage'],stage['selected'])


if __name__=='__main__':
    freeze(*map(Path,sys.argv[1:4]),'--dev' in sys.argv)

