"""Package only the released inference files, build recipes and appropriate notices."""
import argparse,hashlib,json
from pathlib import Path
from zipfile import ZipFile,ZIP_DEFLATED
from shutil import copyfile
from export15 import sha,read,write
HERE=Path(__file__).resolve().parent

def pack(root):
    m=root/'model'
    src=HERE.parent
    for file in ('fifteenth.py','semantic15.py','document15.py','verify.py'):
        assert sha(m/file)==sha(HERE/file),file
    for file in ('README.md','NOTICE.txt'):copyfile(HERE/file,m/file)
    allowed={'.py','.onnx','.json','.LICENSE','.mjs','.txt','.md','.gz'}
    files={f.name:f for f in m.iterdir() if f.is_file() and f.suffix in allowed}
    cfg=read(m/'generator.json')
    for k,h in cfg['files'].items():assert h==sha(files[k])
    assert set(cfg['sizes'])=={k for k in files if k.endswith('.onnx')}
    assert sum(files[x].stat().st_size for x in cfg['sizes'])==cfg['bytes']
    for f in ('training.json','local.py','Preview.cs'):files[f]=root/f
    assert read(files['training.json'])['sha256']==cfg['checkpoint']
    assert sha(root/'MORAI-Polish-1.5.safetensors')==cfg['checkpoint']
    for item in ['download.py','sources.json']:files['recipe/lite/'+item]=src.parent/'lite'/item
    for folder in [src]+[src/('v'+str(i)) for i in range(7,16)]:
        for path in folder.iterdir():
            if not path.is_file():continue
            if path.suffix in {'.py','.mjs','.txt','.cmd','.cs','.md','.html'} or (folder!=src and path.suffix=='.json'):
                files['recipe/polish/'+path.relative_to(src).as_posix()]=path
    code={k:sha(p) for k,p in sorted(files.items())}
    target=root/'MORAI-Polish-1.5.zip'
    with ZipFile(target,'w',compression=ZIP_DEFLATED,compresslevel=4) as z:
        for k,path in sorted(files.items()):z.write(path,k)
        z.writestr('SHA256SUMS.txt',''.join(v+'  '+k+'\n' for k,v in code.items()))
    with ZipFile(target) as z:
        assert z.testzip() is None
        for name,h in code.items():assert hashlib.sha256(z.read(name)).hexdigest()==h
    h=sha(target)
    target.with_suffix('.sha256').write_text(h+'  '+target.name+'\n','utf8')
    print(len(files),target.stat().st_size,h)
if __name__=='__main__':
    import sys
    pack(Path(sys.argv[1]))
