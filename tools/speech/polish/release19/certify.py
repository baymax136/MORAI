"""Verify a deployed or rebuilt 1.9 runtime. Requires only Python 3.11."""
from pathlib import Path
import argparse
import hashlib
import json
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'review19'))
from assemble import MODEL,SIZE,tree,digest

LOCAL={'preview.png','MORAI-Polish.exe'}


def require(ok,description):
    if not ok:
        raise ValueError(description)


def fingerprint(obj):
    return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def summarize(root):
    files=tree(root)
    js=lambda name:json.loads((root/name).read_bytes())
    cfg=js('model/generator.json')
    budget=js('budget19.json')
    require(cfg['version']=='1.9','Unexpected edition')
    require(budget['files']==cfg['files'] and cfg['sizes']==budget['sizes'],'Different budget')
    require(sum(cfg['sizes'].values())==cfg['bytes']==budget['bytes']==SIZE,'Model size mismatch')
    require(cfg['checkpoint']==budget['checkpoint']==MODEL==fingerprint(cfg['files']),'Checkpoint mismatch')
    require(set(cfg['files'])-set(cfg['sizes'])=={'vocab.json','characters.json','readings.gz'},'Unexpected shared files')
    for k,code in cfg['files'].items():
        require(files['model/'+k]==code,'Weight mismatch for '+k)
    for k,n in cfg['sizes'].items():
        require((root/'model'/k).stat().st_size==n,'Wrong size for '+k)
    scripts={k:v for k,v in files.items() if k.endswith('.py') and Path(k).stem not in ('local','verify19','verify')}
    require(LOCAL<=files.keys(),'Incomplete Windows build')
    return dict(model=MODEL,bytes=SIZE,files=fingerprint(scripts),runtime=digest(files),entries=files)


def check(root,book,rebuilt=False):
    actual=summarize(root)
    for name in ('model','bytes','files'):
        require(actual[name]==book[name],'Different '+name)
    expected=book['entries']
    require(digest(expected)==book['runtime'],'Invalid inventory hash')
    require(set(actual['entries'])==set(expected),'Runtime file list mismatch')
    changed={k for k,v in expected.items() if v!=actual['entries'][k]}
    require(changed<=(LOCAL if rebuilt else set()),'Changed files '+repr(sorted(changed)))
    if rebuilt:
        require((root/'MORAI-Polish.exe').read_bytes().startswith(b'MZ'),'Missing launcher')
        require((root/'preview.png').read_bytes().startswith(b'\x89PNG\r\n\x1a\n'),'Invalid preview')
    return dict(bytes=actual['bytes'],model=actual['model'],files=actual['files'],
                verified=len(expected)-len(changed),compiledLocally=sorted(changed))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('manifest',type=Path)
    p.add_argument('--rebuilt',action='store_true')
    a=p.parse_args()
    print(json.dumps(check(a.root,json.loads(a.manifest.read_bytes()),a.rebuilt)))
