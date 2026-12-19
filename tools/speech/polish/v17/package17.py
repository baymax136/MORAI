"""Create a self-checked inference package without local profiles, corpora or ASR."""
import hashlib
import json
from pathlib import Path
from shutil import copyfile
import sys
from zipfile import ZIP_DEFLATED, ZipFile

HERE=Path(__file__).resolve().parent


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text('utf-8'))


def pack(output):
    if not __debug__:
        raise RuntimeError('Checks require assertions')
    model=output/'model'
    src=HERE.parent
    meta=read(model/'generator.json')
    train=read(output/'training.json')
    assert meta['version']=='1.7' and meta['bytes']==train['modelBytes']<=245416096
    assert digest(output/'MORAI-Polish-1.7.safetensors')==meta['checkpoint']==train['sha256']
    assert sum(meta['sizes'].values())==meta['bytes']
    for name,size in meta['sizes'].items():
        assert (model/name).stat().st_size==size
    for name,code in meta['files'].items():
        assert digest(model/name)==code
    for name in ('recovery17.py','audio17.py','seventeenth.py','document17.py','wave17.py','test_audio17.py'):
        assert digest(model/name)==digest(HERE/name),name
    assert digest(model/'verify.py')==digest(HERE/'verify17.py')
    if (output/'scores17.json').exists():
        from bench17 import script_identity
        score=read(output/'scores17.json')
        assert score['models']['1.7']['scripts']==script_identity(model,'1.7')
        assert score['models']['1.7']['checkpoint']==meta['checkpoint']
    for name in ('README.md','REPRODUCE.md','NOTICE.txt'):
        copyfile(HERE/name,model/name)
    allowed={'.py','.onnx','.json','.LICENSE','.mjs','.txt','.md','.gz','.z','.npz'}
    files={p.name:p for p in model.iterdir() if p.is_file() and p.suffix in allowed}
    assert set(meta['sizes'])=={k for k in files if k.endswith(('.onnx','.z','.npz'))}|{'layout.json'}
    for name in ('local.py','Preview.cs','revision17.py','recapture17.py'):
        copyfile(HERE/name,output/name)
        files[name]=output/name
    files['training.json']=output/'training.json'
    for name in ('download.py','sources.json'):
        files['recipe/lite/'+name]=src.parent/'lite'/name
    for folder in [src]+[src/('v'+str(i)) for i in range(7,18)]:
        for p in folder.iterdir():
            if not p.is_file():
                continue
            if p.suffix in {'.py','.mjs','.txt','.cmd','.cs','.md','.html','.ps1'} or (folder!=src and p.suffix=='.json'):
                files['recipe/polish/'+p.relative_to(src).as_posix()]=p
    for key,p in files.items():
        assert not p.is_symlink() and p.is_file()
        assert not key.startswith('recipe/') or p.stat().st_size<2**20,key
    hashes={k:digest(v) for k,v in sorted(files.items())}
    manifest=''.join(h+'  '+k+'\n' for k,h in hashes.items())
    target=output/'MORAI-Polish-1.7.zip'
    tmp=target.with_suffix('.pending')
    try:
        with ZipFile(tmp,'w',compression=ZIP_DEFLATED,compresslevel=6) as arc:
            for key,p in sorted(files.items()):
                arc.write(p,key)
            arc.writestr('SHA256SUMS.txt',manifest)
        with ZipFile(tmp) as arc:
            assert len(arc.namelist())==len(hashes)+1 and arc.read('SHA256SUMS.txt').decode()==manifest
            for k,code in hashes.items():
                with arc.open(k) as f:
                    assert hashlib.file_digest(f,'sha256').hexdigest()==code,k
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)
    code=digest(target)
    target.with_suffix('.sha256').write_text(code+'  '+target.name+'\n','utf-8')
    print(len(hashes),target.stat().st_size,code)


if __name__=='__main__':
    pack(Path(sys.argv[1]))
