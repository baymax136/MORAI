"""Re-open both ZIPs and compare every archived member with its source."""
from pathlib import Path
import hashlib
import sys
import json
from shutil import copyfile
from tempfile import NamedTemporaryFile
from zipfile import ZipFile, ZIP_DEFLATED

HERE=Path(__file__).resolve().parent
NAME='MORAI-Polish-1.8'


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
    with NamedTemporaryFile(suffix='.pending',delete=False) as tmp:
        pending=Path(tmp.name)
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
    training=read(out/'training18.json')
    written=read(out/'written18.json')
    voice=read(out/'voice18.json')
    confirm=read(out/'confirm18.json')
    repeat=read(out/'recheck18.json')
    timed=read(out/'speed18.json')
    chain=read(out/'chain18.json')
    assert cfg['version']==cfg['variant']=='1.8'
    assert cfg['bytes']==training['modelBytes']==sum(cfg['sizes'].values())==244927404
    assert training['parameters']==1626126 and training['tuned']==30920
    assert digest(out/(NAME+'.safetensors'))==cfg['checkpoint']==training['weights']==written['models']['1.8']['checkpoint']
    assert script_identity(folder,'1.8')==written['models']['1.8']['model']
    assert timed['identity']==written['models']['1.8'] and timed['summary']['changedOutputs']==0
    assert repeat['policy']==confirm['models']['final']['final']==digest(out/'final18.py')
    assert repeat['delivery']==digest(out/'delivery18.py')
    assert repeat['initial']==digest(out/'written18.json')
    assert voice['corpus']==digest(out/'corpus18.json') and all(voice['previousMatches'].values())
    assert chain['audio']==digest(out/'audio18.py') and chain['voice']==digest(out/'voice18.json')
    manual=read(out/'manual18.json')
    assert manual['script']==digest(out/'local.py') and manual['audio']==digest(out/'audio18.json')
    assert all(written['historyChecks'].values())
    assert all(digest(out/k)==h for k,h in written['models']['1.8']['scripts'].items())
    assert all(digest(out/k)==h for k,h in voice['runs']['new']['model']['scripts'].items())
    assert all((folder/k).stat().st_size==size for k,size in cfg['sizes'].items())
    assert all(digest(folder/k)==code for k,code in cfg['files'].items())
    for name in ('README.md','NOTICE.txt','REPRODUCE.md'):
        copyfile(HERE/name,folder/name)
    model={p.name:p for p in folder.iterdir() if p.is_file() and
           p.suffix in {'.py','.onnx','.json','.LICENSE','.mjs','.txt','.md','.gz','.z','.npz'}}
    assert set(cfg['sizes'])=={k for k in model if k.endswith(('.onnx','.z','.npz'))}|{'layout.json'}
    assert all(digest(model[p])==digest(HERE/p) for p in ('context18.py','judge18.py'))
    for k in ('polish18.py','revision18.py','audio18.py','final18.py','delivery18.py',
              'local.py','Preview.cs','verify18.py','MORAI-Polish.cmd'):
        assert digest(out/k)==digest(HERE/k)
        model[k]=out/k
    for k in ('training18.json','MORAI-Polish.exe'):
        model[k]=out/k
    archive(out,NAME,model)
    src=HERE.parent
    recipe={'lite/'+k:src.parent/'lite'/k for k in ('download.py','sources.json')}
    for directory in [src,HERE,src/'v17text']+[src/('v'+str(i)) for i in range(7,18)]:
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
