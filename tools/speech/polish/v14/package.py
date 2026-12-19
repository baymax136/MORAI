"""Bundle runtime and public recipes only. No benchmark inputs or other model packs."""
import argparse
import hashlib
import json
from pathlib import Path
from shutil import copyfile
from zipfile import ZIP_DEFLATED, ZipFile

HERE=Path(__file__).resolve().parent
RUNTIME=('acoustics14.mjs','senses14.py','select14.py','fourteenth.py','document14.py','seams13.py','prompt13.py','document13.py','phonetic13.py','thirteenth.py','readings.gz','pypinyin.LICENSE','jieba.LICENSE','acoustics13.mjs','twelfth.py','context12.py','prompt12.py','lexicon12.py','eleventh.py','roles11.py','revision11.py','changes.py','restart.py','tenth.py','bridge10.mjs','ninth.py','seams.py','decision.py','acoustic.py','bridge9.mjs','bridge.mjs','stitch.py','eighth.py','turns.py','cadence.py','engine.py','codec.py','writing.py','utterance.py','quantities.py','clause_policy.py',
         'polish.py','vocab.json','morai-polish.onnx','morai-anchor.onnx','listen.onnx','generate.onnx',
         'generator.json','LICENSE-MIT.txt','LICENSE-Apache-2.0.txt')


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def bundle(root):
    m=root/'model'
    parent=HERE.parent
    for file in ('senses14.py','select14.py','fourteenth.py','document14.py','acoustics14.mjs'):
        if sha(m/file)!=sha(HERE/file):
            raise ValueError('Wrong runtime '+file)
    for file in ('README.md','verify.py'):
        copyfile(HERE/file,m/file)
    original=(parent/'NOTICE.txt').read_text('utf8')
    text=(HERE/'NOTICE.txt').read_text('utf8')+'\n\n'+original
    (m/'NOTICE.txt').write_text(text,'utf8')
    files={x:m/x for x in (*RUNTIME,'verify.py','README.md','NOTICE.txt')}
    for name in ('local.py','Preview.cs','training.json'):
        files[name]=root/name
    data=json.loads(files['training.json'].read_text('utf8'))
    for name,digest in data['release'].items():
        if digest!=sha(files[name]):
            raise ValueError('Wrong artifact '+name)
    cfg=json.loads(files['generator.json'].read_text('utf8'))
    for key,h in cfg['files'].items():
        if sha(files[key])!=h:
            raise ValueError('Wrong model '+key)
    # Evaluation requires the repository audio modules and separate public
    # data, previous checkpoint and local comparison binaries.
    for path in parent.iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.cmd','.cs'):
            files['recipe/polish/'+path.name]=path
    for k in ('download.py','sources.json'):
        files['recipe/lite/'+k]=parent.parent/'lite'/k
    for path in parent.joinpath('v7').iterdir():
        if path.is_file() and (path.suffix in ('.py','.mjs','.txt','.md','.html') or path.name=='fresh.json'):
            files['recipe/polish/v7/'+path.name]=path
    for path in parent.joinpath('v8').iterdir():
        if path.is_file() and (path.suffix in ('.py','.mjs','.txt','.md','.html') or path.name=='fresh8.json'):
            files['recipe/polish/v8/'+path.name]=path
    for path in parent.joinpath('v9').iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v9/'+path.name]=path
    for path in parent.joinpath('v10').iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v10/'+path.name]=path
    for path in parent.joinpath('v11').iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v11/'+path.name]=path
    for path in parent.joinpath('v12').iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v12/'+path.name]=path
    for path in parent.joinpath('v13').iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v13/'+path.name]=path
    for path in HERE.iterdir():
        if path.is_file() and path.suffix in ('.py','.mjs','.txt','.md','.html','.json'):
            files['recipe/polish/v14/'+path.name]=path
    code={k:sha(p) for k,p in sorted(files.items())}
    target=root/'MORAI-Polish-1.4.zip'
    with ZipFile(target,'w',compression=ZIP_DEFLATED,compresslevel=4) as z:
        for k,path in sorted(files.items()):
            z.write(path,k)
        z.writestr('SHA256SUMS.txt',''.join(v+'  '+k+'\n' for k,v in code.items()))
    with ZipFile(target) as z:
        assert z.testzip() is None
        for name,h in code.items():
            assert hashlib.sha256(z.read(name)).hexdigest()==h
    assert 200_000_000<=target.stat().st_size<=500_000_000
    h=sha(target)
    target.with_suffix('.sha256').write_text(h+'  '+target.name+'\n','utf8')
    print(len(files),target.stat().st_size,h)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    bundle(p.parse_args().root)
