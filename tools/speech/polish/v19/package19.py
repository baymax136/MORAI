"""Build a self-checked runtime ZIP and a separate, reproducible source bundle.

The runtime ZIP contains neither the third-party recognizer nor a second copy
of the weights. Only explicit files in the source tree and the sealed
research checkpoint enter the development package. Never glob the QA area.
"""
from pathlib import Path,PurePosixPath
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
import hashlib,json,sys,argparse
from offline19 import KIT,SHA,SOURCE

HERE=Path(__file__).resolve().parent
SPEECH=HERE.parents[1]
BASE=HERE.parents[3]
RUNTIME='MORAI-Polish-1.9.zip'
WEIGHTS='MORAI-Polish-1.9.safetensors'
DOCS=('README.md','NOTICE.txt','REPRODUCE.md')
DEPENDENCIES=('tools/speech/lite/download.py','tools/speech/lite/sources.json','build/tray.ico')
FRONT=('polish19.py','local.py','audio19.py','Preview.cs','MORAI-Polish.cmd','MORAI-Polish.exe',
       'budget19.json','verify19.py')
SAFE=('.py','.ps1','.cs','.cmd','.json','.mjs','.in','.txt','.md')
MODEL=('.py','.mjs','.txt','.onnx','.z','.npz','.bin','.json','.gz','.LICENSE')
SEAL='release.sha256'


def digest(p):
    with p.open('rb')as file:
        return hashlib.file_digest(file,'sha256').hexdigest()


def read(p):
    return json.loads(p.read_text('utf8'))


def fingerprint(obj):
    return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def write_checked(path,data):
    if path.is_file():
        assert path.read_bytes()==data,path
    else:
        with path.open('xb')as f:f.write(data)


def check_name(path):
    assert path and '\\'not in path and ':'not in path and '\n'not in path and '\r'not in path
    key=PurePosixPath(path)
    assert str(key)==path and not key.is_absolute() and '..' not in key.parts


def manifest(files):
    assert files and len({k.casefold()for k in files})==len(files)
    lines=[]
    for name,p in sorted(files.items()):
        check_name(name)
        assert p.is_file()and not p.is_symlink(),p
        lines.append(digest(p)+'  '+name+'\n')
    return ''.join(lines).encode('utf8')


def zip_checked(out,files):
    sums=manifest(files)
    member='SHA256SUMS.txt'
    assert member not in files
    tmp=out.with_suffix('.pending')
    if not out.exists():
        assert not tmp.exists()
        try:
            with ZipFile(tmp,'x')as z:
                for path,src in sorted(files.items()):
                    z.writestr(ZipInfo(path),src.read_bytes(),compress_type=ZIP_DEFLATED,compresslevel=6)
                z.writestr(ZipInfo(member),sums)
            validate_zip(tmp,files,sums)
            tmp.rename(out)
        finally:
            tmp.unlink(missing_ok=True)
    validate_zip(out,files,sums)
    code=digest(out)
    write_checked(out.with_suffix('.sha256'),(code+'  '+out.name+'\n').encode())
    print(out.name,len(files),out.stat().st_size,code,flush=True)


def validate_zip(path,files,expected):
    with ZipFile(path)as z:
        assert len(z.namelist())==len(files)+1 and z.read('SHA256SUMS.txt')==expected
        for line in expected.decode('utf8').splitlines():
            h,name=line.split('  ',1)
            with z.open(name)as stream:
                assert hashlib.file_digest(stream,'sha256').hexdigest()==h,name


def recipe(train,lock):
    sources={k:BASE/k for k in DEPENDENCIES}
    src=HERE.parent
    for folder in (src,HERE,src/'v17text',*(src/('v'+str(i))for i in range(7,19))):
        for p in folder.iterdir():
            if (not p.is_file()or p.suffix not in SAFE or (folder==src and p.suffix=='.json')):continue
            assert p.stat().st_size<2**20,p.name
            sources[p.relative_to(BASE).as_posix()]=p
    for k in [*lock['implementation'],*lock['evaluators'],'protocol19.json','finaltext19.json']:
        path=(HERE/k).resolve()
        assert path.relative_to(BASE).as_posix()in sources,k
    assert digest(train/KIT)==SHA
    for k in (WEIGHTS,'budget19.json','training19.json',KIT):
        sources['weights/'+k]=train/k
    for k in DOCS:
        sources[k]=HERE/k
    return sources


def verify_build(home,train,lockfile):
    lock=read(lockfile)
    for fields in ('implementation','evaluators'):
        for k,v in lock[fields].items():assert digest(HERE/k)==v,k
    assert digest(HERE/'protocol19.json')==lock['policy']
    assert digest(HERE/'finaltext19.json')==lock['corpora']['authored']['task']
    for k,v in lock['build'].items():assert digest(home/k)==v,k
    assert digest(train/WEIGHTS)==lock['training'] and digest(train/'training19.json')==lock['metadata']
    cfg=read(home/'model/generator.json')
    budget=read(home/'budget19.json')
    training=read(train/'training19.json')
    assert budget==read(train/'budget19.json')
    assert training['files']==lock['files']and training['weights']==lock['training']
    assert training['fp16']==7496830 and training['tensorCount']==529 and len(training['packs'])==18
    assert cfg['version']==lock['version']=='1.9'
    assert cfg['files']==budget['files'] and cfg['sizes']==budget['sizes']
    assert lock['model']==cfg['checkpoint']==budget['checkpoint']==training['checkpoint']==fingerprint(cfg['files'])
    assert cfg['bytes']==budget['bytes']==lock['bytes']==sum(cfg['sizes'].values())==244927404
    files={k:home/k for k in FRONT}
    for name,code in cfg['files'].items():
        assert digest(home/'model'/name)==code,name
    for name,size in cfg['sizes'].items():
        assert size==(home/'model'/name).stat().st_size
    scripts={p.relative_to(home).as_posix():digest(p) for p in home.rglob('*.py')
             if p.stem not in ('local','verify19','verify')}
    assert fingerprint(scripts)==lock['files']
    for f in (home/'model').iterdir():
        if f.is_dir():
            assert f.name=='__pycache__'
            continue
        assert f.suffix in MODEL,f.name
        files['model/'+f.name]=f
    assert set(cfg['sizes'])=={p.name for p in files.values()if p.suffix in ('.onnx','.z','.bin','.npz')}|{'layout.json'}
    return lock,files


def package(home,train,lockfile):
    lock,files=verify_build(home,train,lockfile)
    assert digest(home/'evaluation'/'lock.json')==digest(lockfile)
    assert digest(home/'evaluation'/'input-proof.json')==lock['evidence']
    for k in DOCS:
        assert digest(home/k)==digest(HERE/k)
        files[k]=home/k
    for k in (WEIGHTS,'training19.json'):
        assert digest(home/k)==digest(train/k)
    zip_checked(home/RUNTIME,files)
    zip_checked(home/SOURCE,recipe(train,lock))
    print('ok',lock['model'],lock['files'])


def seal(home):
    for p in [RUNTIME,SOURCE]:
        assert (home/Path(p).with_suffix('.sha256')).read_bytes()==(digest(home/p)+'  '+p+'\n').encode()
    for k in [*DOCS,'report.md','comparison.html','evaluation/lock.json','evaluation/input-proof.json',
              'evaluation/voice.json','evaluation/written.json','evaluation/timing.json']:
        assert (home/k).is_file(),k
    listing={}
    for p in home.rglob('*'):
        if not p.is_file()or p==home/SEAL:continue
        assert not p.is_symlink()and p.resolve().is_relative_to(home.resolve())
        assert p.suffix in (*MODEL,'.md','.cs','.exe','.cmd','.zip','.sha256','.safetensors','.html','.png'),p.name
        listing[p.relative_to(home).as_posix()]=p
    write_checked(home/SEAL,manifest(listing))
    print(len(listing),digest(home/SEAL))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('task',choices=('archive','seal','verify'))
    p.add_argument('home',type=Path)
    p.add_argument('training',type=Path)
    p.add_argument('lock',type=Path)
    a=p.parse_args()
    if a.task=='verify':
        for k in (RUNTIME,SOURCE,SEAL,Path(RUNTIME).with_suffix('.sha256'),Path(SOURCE).with_suffix('.sha256')):
            assert (a.home/k).is_file()
    package(a.home,a.training,a.lock)
    if a.task!='archive':seal(a.home)

