"""Seal the third runtime, every common input and the declared protocol."""
from pathlib import Path
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend([str(HERE),str(HERE.parent/'review19')])
import harden
import gate as prior
import text_protocol
from field19 import data,digest,fingerprint,load,raw
from trialgate19 import once
from record19 import load_run
from bench19 import runtime

D=load(HERE/'protocol.json')
NAMES=tuple(D["data"])
VERSION=D["run"]
SECOND='f2ae3735417b2af5455f8485fcc5a8b870452f7afe953806027fd0a4645c86eb'
WRITTEN='c50cf72a47927ca1c641ca95f3a033a977c3ba2014f6d82840cd4f2527c74d14'
SOURCES=('freeze.py','protocol.json','harden.py','text_protocol.py','fieldtext19.json',
         'select_more.py','select_other.py','listening.py','bind_intent.py','ratings.py',
         'preserve.py','writing.py','revisit.py','read_modes.py',*(m+'.py' for m in harden.MODULES))


def observations(w,name,full):
    method,n=D['data'][name]
    summary=load(w/name/'summary.json')
    manifest=data(w,name)
    assert summary['prior']==SECOND and summary['method']==digest(HERE/method)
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
    assert digest(w/'review-lock.json')==SECOND
    old=load(w/'review-lock.json')
    assert old['runtime']==harden.BASE and old['version']==D['base']
    assert prior.PREVIOUS==old['previous']==digest(w/'shipLock19.json')
    assert old['code']=={k:digest(prior.HERE/k) for k in prior.SOURCE}
    source={k:digest(HERE/k) for k in SOURCES}
    for name in ('voice_check','turn_check','turnlabels','written_check','more_check'):
        source['../review19/'+name+'.py']=digest(prior.HERE/(name+'.py'))
    root=harden.tree(model)
    spec=load(model/'budget19.json')
    assert spec['checkpoint']==old['model']==harden.MODEL
    assert sum(spec['sizes'].values())==old['bytes']==harden.SIZE
    for k,n in spec['sizes'].items():
        assert (model/'model'/k).stat().st_size==n and root['model/'+k]==spec['files'][k]
    for k in harden.MODULES:
        assert (HERE/(k+'.py')).read_text('utf8').rstrip()==(model/'model'/(k+'.py')).read_text('utf8').rstrip()
    path=w/'qa19/written/fieldtext19.lock.json'
    assert digest(path)==WRITTEN
    authored=load(path)
    assert authored['task']==source['fieldtext19.json'] and authored['n']==D['writtenCount']
    docs={name:observations(w,name,full) for name in NAMES}
    keys=[row['sha256'] for name in NAMES for row in data(w,name)]
    assert len(set(keys))==len(keys)==sum(item['n'] for item in docs.values())
    proof=load(w/'proof1293.json')
    assert all(item['backend']==proof['inputs']['backend'] for item in docs.values())
    if full:
        prior.checked(w,w/'trial1546')
        related={*proof['inputs']['audio'],*old['audio'],'archive'}
        assert not set(keys).intersection(row['sha256'] for k in related for row in data(w,k))
    return dict(version=VERSION,previous=SECOND,code=source,model=harden.MODEL,bytes=harden.SIZE,
                runtime=harden.digest(root),files=runtime(model),count=len(root),audio=docs,
                written=authored['content'],rules=source['protocol.json'],capture=fingerprint(sorted(keys)))


def checked(w,root,full=False):
    before=load(w/'quality-lock.json')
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
    path=args.work/'quality-lock.json'
    book=make(args.work,args.root,args.task!='check')
    if args.task=='seal':
        once(path,book)
    if args.task!='preflight':
        assert load(path)==book
        print(digest(path))
    print(book['runtime'],book['files'],book['bytes'],book['count'])


if __name__=='__main__':
    main()
