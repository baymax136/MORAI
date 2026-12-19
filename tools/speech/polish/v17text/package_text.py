"""Re-open both ZIPs and compare every archived member with its source."""
from pathlib import Path
import hashlib
import sys
import json
from shutil import copyfile
from zipfile import ZipFile, ZIP_DEFLATED

HERE=Path(__file__).resolve().parent
NAME='MORAI-Polish-1.7-text'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text('utf8'))


def archive(folder,name,files):
    for k,p in files.items():
        assert p.is_file() and not p.is_symlink() and not Path(k).is_absolute() and '..' not in Path(k).parts
    hashes={k:digest(p) for k,p in sorted(files.items())}
    manifest=''.join(h+'  '+k+'\n' for k,h in hashes.items())
    target=folder/(name+'.zip')
    pending=target.with_suffix('.pending')
    try:
        with ZipFile(pending,'w',compression=ZIP_DEFLATED,compresslevel=6) as z:
            for key,p in sorted(files.items()):
                z.write(p,key)
            z.writestr('SHA256SUMS.txt',manifest)
        with ZipFile(pending) as z:
            assert len(z.namelist())==len(files)+1 and z.read('SHA256SUMS.txt').decode()==manifest
            for key,expected in hashes.items():
                with z.open(key) as f:
                    assert hashlib.file_digest(f,'sha256').hexdigest()==expected,key
        pending.replace(target)
    finally:
        pending.unlink(missing_ok=True)
    value=digest(target)
    target.with_suffix('.sha256').write_text(value+'  '+target.name+'\n','utf8')
    print(name,len(hashes),target.stat().st_size,value)


def pack(out):
    from bench_text import script_identity
    folder=out/'model'
    cfg=read(folder/'generator.json')
    training=read(out/'training-text.json')
    score=read(out/'scores-text.json')
    assert cfg['version']=='1.7' and cfg['variant']=='1.7-text'
    assert cfg['bytes']==training['modelBytes']==sum(cfg['sizes'].values())==244927404
    assert training['parameters']==1626126 and training['optimized']==291145
    assert digest(out/(NAME+'.safetensors'))==cfg['checkpoint']==training['sha256']==score['models']['text']['checkpoint']
    assert script_identity(folder,'text')==score['models']['text']['scripts']
    assert all((folder/k).stat().st_size==size for k,size in cfg['sizes'].items())
    assert all(digest(folder/k)==code for k,code in cfg['files'].items())
    assert all(digest(out/k)==code for k,code in read(out/'final-revision.json')['scripts'].items())
    for name in ('README.md','NOTICE.txt','REPRODUCE.md'):
        copyfile(HERE/name,folder/name)
    model={p.name:p for p in folder.iterdir() if p.is_file() and
           p.suffix in {'.py','.onnx','.json','.LICENSE','.mjs','.txt','.md','.gz','.z','.npz'}}
    assert set(cfg['sizes'])=={k for k in model if k.endswith(('.onnx','.z','.npz'))}|{'layout.json'}
    assert all(digest(model[p])==digest(HERE/p) for p in ('text17.py','spoken17.py','sound_text.py','span_text.py'))
    for k in ('polish_text.py','release17.py','refined17.py','transfer17.py','dialogue17.py','explicit_release.py',
              'local.py','Preview.cs','verify_release.py'):
        assert digest(out/k)==digest(HERE/k)
        model[k]=out/k
    model['training-text.json']=out/'training-text.json'
    archive(out,NAME,model)
    src=HERE.parent
    recipe={'lite/'+k:src.parent/'lite'/k for k in ('download.py','sources.json')}
    for directory in [src,HERE]+[src/('v'+str(i)) for i in range(7,18)]:
        for p in directory.iterdir():
            if not p.is_file():
                continue
            if p.suffix in {'.py','.mjs','.txt','.cmd','.cs','.md','.html','.ps1'} or (directory!=src and p.suffix=='.json'):
                assert p.stat().st_size<2**20
                recipe['polish/'+p.relative_to(src).as_posix()]=p
    archive(out,NAME+'-source',recipe)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Run without -O')
    pack(Path(sys.argv[1]))

