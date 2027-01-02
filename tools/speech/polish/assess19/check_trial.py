"""Bind the desktop update to the finished baseline and the held-out recordings."""
from pathlib import Path
import hashlib
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend((str(HERE),str(HERE.parent/'release19')))
from field19 import data,load,digest,h,raw,fingerprint
from trialgate19 import once
from bench19 import runtime
from record19 import load_run
import lock_trial as old
import certify
import rebuild19
import sessions

D=load(HERE/'plan19.json')
VERSION=D['run']
GROUPS=NAMES=tuple(D['data'])
APP='ready-engine.json'
TRIAL=LOCK='final-lock.json'
CODE=('check_trial.py','rebuild19.py','sessions.py','recordings.json','plan19.json',
      'listen.cs.in','judging.py','words.py','evaluate.py','timed_pair.py',
      'latency.py','stress.py',*rebuild19.ENGINE)


def inputs(w):
    assert digest(w/'desktop-lock.json')==D['previous']==sessions.FROZEN
    assert digest(w/'desktop-codes.json')==D['ratings']
    assert digest(w/'final-engine.json')==D['preflight']['candidate']
    assert digest(HERE/(D['extra']+'.json'))==D['preflight']['draftText']
    proofs={}
    for name,(n,sha) in D['data'].items():
        f=w/name/'summary.json'
        assert digest(f)==sha
        review=load(f)
        assert review['total']==n and review['lock']==D['previous']
        assert review['method']==digest(HERE/'sessions.py') and review['source']==digest(HERE/'recordings.json')
        assert review['manifest']==fingerprint(data(w,name))
        proofs[name]=sha
    return proofs


def build(w,root,full=False):
    if not __debug__:
        raise RuntimeError('Enable assertions')
    selection=inputs(w)
    base=w/'desk2064'
    prev=old.engine(w,base,full)
    assert prev['version']==D['base']
    assert prev['code']==load(w/'desktop-lock.json')['code']
    original=certify.summarize(base)
    now=certify.summarize(root)
    assert prev['runtime']==original['runtime']
    assert prev['bytes']==now['bytes'] and prev['model']==now['model']
    assert runtime(root)==now['files']
    expected={name:code for name,code in original['entries'].items() if name not in certify.LOCAL}
    for name,payload in rebuild19.projected(base).items():
        expected[name]=hashlib.sha256(payload).hexdigest()
    assert expected=={name:v for name,v in now['entries'].items() if name not in certify.LOCAL}
    assert (root/'MORAI-Polish.exe').read_bytes().startswith(b'MZ')
    assert (root/'preview.png').read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    scripts={s:digest(HERE/s)for s in CODE}
    return dict(version=VERSION,previous=D['previous'],bytes=now['bytes'],model=now['model'],files=now['files'],
                runtime=now['runtime'],count=len(now['entries']),code=scripts,selection=selection,
                rules=scripts['plan19.json'],legacy=fingerprint(prev))


def engine(w,root,full=False):
    stored=load(w/APP)
    assert stored==build(w,root,full)
    return stored


def observations(w,k,full):
    clips=data(w,k)
    s=load(w/k/'summary.json')
    packet=load_run(w,k,'whole')
    heard=[r['heard']for r in packet['rows']]
    assert len(clips)==s['total']==len(heard)
    assert all(len(g)==3 and all(type(t) is str for t in g)for g in heard)
    assert all(row['key']==v['sha256']for row,v in zip(packet['rows'],clips,strict=True))
    assert fingerprint([v['sha256']for v in clips])==packet['source']
    assert packet['backend']==load(w/'proof1293.json')['inputs']['backend']
    assert packet['script']==digest(HERE.parent/'v19'/'record19.py')
    if full:
        assert abs(sum(len(raw(w,v))for v in clips)/32000-s['seconds'])<.02
    return dict(n=s['total'],seconds=s['seconds'],sessions=s['sessions'],manifest=s['manifest'],
                labels=fingerprint([v['expected']for v in clips]),observations=fingerprint(heard),audio=packet['source'],
                backend=packet['backend'],inputs=fingerprint([v[0]for v in heard]),
                source=digest(w/'observations'/(k+'-whole.json')))


def complete(w,root,full=False,parent=None):
    import words
    record=engine(w,root)
    audio={k:observations(w,k,full)for k in GROUPS}
    clips=[v for k in GROUPS for v in data(w,k)]
    hashes={v['sha256'] for v in clips}
    assert len(hashes)==len(clips)==sum(v['n']for v in audio.values())
    book=load(words.path(w))
    assert book['engine']==digest(w/APP) and book['task']==digest(HERE/(D['written']+'.json'))
    additional=load(words.path(w,D['extra']))
    assert additional['engine']==digest(w/APP) and additional['task']==D['preflight']['draftText']
    if full:
        if parent is None:
            raise ValueError('Supply --parent')
        assert book==words.inventory(w,parent)
        assert additional==words.inventory(w,parent,D['extra'])
        assert len({v['session']for k in D['primary'] for v in data(w,k)})==10
        (seen,waves,intervals),proof=sessions.memory(w,parent,load(sessions.META)['files'])
        assert all(load(w/k/'summary.json')['guard']==proof for k in GROUPS)
        assert not hashes.intersection(waves)
        assert not {h(t['expected']) for t in clips}.intersection(seen)
        for row in data(w,sessions.CLOSE):
            assert not any(a<row['stop'] and row['start']<b for a,b in intervals[row['session']])
    return dict(record,engine=digest(w/APP),audio=audio,capture=fingerprint(sorted(hashes)),
                written=book['content'],textInputs=digest(words.path(w)),
                extraWritten=additional['content'],extraInputs=digest(words.path(w,D['extra'])))


def locked(w,root,full=False,parent=None):
    doc=load(w/TRIAL)
    assert complete(w,root,full,parent)==doc
    return doc


checked=locked


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=['test','engine','inputs','check'])
    p.add_argument('work',type=Path)
    p.add_argument('model',type=Path)
    p.add_argument('--full',action='store_true')
    p.add_argument('--parent',type=Path)
    a=p.parse_args()
    w=a.work
    if a.command=='test':
        obj=build(w,a.model)
        print(obj['version'],obj['bytes'],obj['runtime'])
    else:
        if a.command=='engine':
            doc=build(w,a.model,True)
            once(w/APP,doc)
        elif a.command=='inputs':
            doc=complete(w,a.model,True,a.parent)
            once(w/TRIAL,doc)
        else:
            doc=locked(w,a.model,a.full,a.parent)
        print(digest(w/(APP if a.command=='engine' else TRIAL)),doc['runtime'],doc['bytes'],doc['count'])

