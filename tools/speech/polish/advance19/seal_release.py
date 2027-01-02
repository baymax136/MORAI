"""Seal the fourth runtime, every common input and the declared protocol."""
from pathlib import Path
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend([str(HERE),str(HERE.parent/'review19')])
import assemble_trial as harden
import gate as prior
import unseen
import freeze as third
from field19 import data,digest,fingerprint,load,raw
from trialgate19 import once
from record19 import load_run
from bench19 import runtime

D=load(HERE/'protocol.json')
NAMES=tuple(D["data"])
VERSION=D["run"]
THIRD='811707ce6e49a62e64703365b32dfc2ad76a74cb36b7cd7258067d78e1cd95ad'
WRITTEN='37292534eaa18cd7530aa8b28b36ac2ca97079c298248970a2b4be1a1510272f'
SOURCES=tuple(sorted(f.name for f in HERE.glob('*') if f.suffix in ('.py','.json')))


def observations(w,name,full):
    method,n=D['data'][name]
    summary=load(w/name/'summary.json')
    manifest=data(w,name)
    assert summary['prior']==THIRD and summary['method']==digest(HERE/method)
    assert summary['manifest']==fingerprint(manifest) and summary['total']==n==len(manifest)
    packet=load_run(w,name,'whole')
    triplets=[q['heard'] for q in packet['rows']]
    assert len(triplets)==n and all(len(g)==3 and all(type(v)==str for v in g) for g in triplets)
    assert packet['script']==digest(HERE.parent/'v19/record19.py')
    if full:
        total=sum(len(raw(w,row)) for row in manifest)
        assert abs(total/32000-summary['seconds'])<.01
    return dict(n=n,seconds=summary['seconds'],manifest=summary['manifest'],
                selection=digest(w/name/'summary.json'),labels=fingerprint([m['expected'] for m in manifest]),
                observations=fingerprint(triplets),audio=packet['source'],backend=packet['backend'],
                inputs=fingerprint([v[0] for v in triplets]),source=digest(w/'observations'/(name+'-whole.json')))


def make(w,model,full=False):
    if not __debug__:
        raise RuntimeError('Assertions required')
    assert digest(w/'quality-lock.json')==THIRD
    old=load(w/'quality-lock.json')
    assert old['runtime']==harden.BASE and old['version']==D['base']
    second=load(w/'review-lock.json')
    assert third.SECOND==old['previous']==digest(w/'review-lock.json')
    assert prior.PREVIOUS==second['previous']==digest(w/'shipLock19.json')
    assert second['code']=={k:digest(prior.HERE/k) for k in prior.SOURCE}
    assert all(digest(third.HERE/k)==v for k,v in old['code'].items())
    source={k:digest(HERE/k) for k in SOURCES}
    for k in ('record19.py','record_safe19.py','bench19.py','bounded19.py','baseline19.py',
              'score19.py','score17.py','heldscore19.py','earcheck19.py','attributed19.py'):
        fname=HERE.parent/'v19'/k
        if fname.exists():source['../v19/'+k]=digest(fname)
    root=harden.tree(model)
    spec=load(model/'budget19.json')
    assert old['model']==harden.MODEL
    metadata=load(model/'model'/'generator.json')
    assert spec['files']==metadata['files'] and spec['sizes']==metadata['sizes']
    assert spec['checkpoint']==metadata['checkpoint']==fingerprint(spec['files'])
    assert spec['metadata'][-1]==(model/'model'/'generator.json').stat().st_size
    assert set(spec['files'])-set(spec['sizes'])=={'vocab.json','readings.gz','characters.json'}
    assert all(root['model/'+name]==value for name,value in spec['files'].items())
    assert sum(spec['sizes'].values())==old['bytes']==harden.SIZE
    for k,n in spec['sizes'].items():
        assert (model/'model'/k).stat().st_size==n and root['model/'+k]==spec['files'][k]
    for k in harden.TOOLING:
        assert (HERE/(k+'.py')).read_text('utf8').rstrip()==(model/'model'/(k+'.py')).read_text('utf8').rstrip()
    path=w/'fourth19/written/openvoice19.lock.json'
    assert digest(path)==WRITTEN
    authored=load(path)
    assert authored['task']==source['openvoice19.json'] and authored['n']==D['writtenCount'] and authored['content']==unseen.CONTENT
    docs={name:observations(w,name,full) for name in NAMES}
    keys=[row['sha256'] for name in NAMES for row in data(w,name)]
    assert len(set(keys))==len(keys)==sum(item['n'] for item in docs.values())
    proof=load(w/'proof1293.json')
    assert all(item['backend']==proof['inputs']['backend'] for item in docs.values())
    if full:
        third.checked(w,w/'c1595',True)
        related={*proof['inputs']['audio'],*old['audio'],*second['audio'],'archive'}
        assert not set(keys).intersection(row['sha256'] for k in related for row in data(w,k))
    return dict(version=VERSION,previous=THIRD,code=source,model=spec['checkpoint'],bytes=harden.SIZE,
                runtime=harden.digest(root),files=runtime(model),count=len(root),audio=docs,
                written=authored['content'],rules=source['protocol.json'],capture=fingerprint(sorted(keys)))


def checked(w,root,full=False):
    before=load(w/'advance-lock.json')
    after=make(w,root,full)
    if before!=after:
        raise ValueError('Runtime, scoring rules or reserved inputs changed')
    return after


def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('task',choices=('preflight','seal','check','all'))
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    args=p.parse_args()
    path=args.work/'advance-lock.json'
    book=make(args.work,args.root,args.task!='check')
    if args.task=='seal':
        once(path,book)
    if args.task!='preflight':
        assert load(path)==book
        print(digest(path))
    print(book['runtime'],book['files'],book['bytes'],book['count'])


if __name__=='__main__':
    main()
