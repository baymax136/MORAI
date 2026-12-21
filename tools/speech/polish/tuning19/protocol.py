"""Bind the desktop update to the finished baseline and the held-out recordings."""
from pathlib import Path
import hashlib
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend((str(HERE),str(HERE.parent/'assess19'),str(HERE.parent/'release19')))
from field19 import data,load,digest,h,raw,fingerprint
from trialgate19 import once
from bench19 import runtime
import check_trial as old
import certify
import overlay
import collect_audio as audio

D=load(HERE/'trial.json')
VERSION=D['run']
GROUPS=NAMES=tuple(D['data'])
APP='tuned-engine.json'
TRIAL=LOCK='tuned-lock.json'
CODE=('protocol.py','overlay.py','collect_audio.py','speechio19.json','trial.json',
      'ears.py','newtext.py','native_replay19.py','paired_scores.py','pair_timing.py',
      'timing.py','safety.py','rolecheck.py','exercise.py','preparecheck.py','textspeed.py','budgets.py','startpair.py',*overlay.ENGINE)


def inputs(w):
    assert digest(w/old.LOCK)==D['previous']==audio.LAST
    assert digest(w/'final-codes.json')==D['ratings']
    assert GROUPS==audio.PANELS
    proofs={}
    for name,(n,sha) in D['data'].items():
        f=w/name/'summary.json'
        assert digest(f)==sha
        review=load(f)
        assert review['total']==n and review['previous']==D['previous']
        assert review['script']==digest(HERE/'collect_audio.py') and review['source']==digest(audio.META)
        assert review['manifest']==fingerprint(data(w,name))
        proofs[name]=sha
    return proofs


def build(w,root,full=False):
    if not __debug__:
        raise RuntimeError('Enable assertions')
    selection=inputs(w)
    base=w/'desk2126'
    prev=old.locked(w,base)
    assert prev['version']==D['base']
    assert prev['code']==load(w/old.LOCK)['code']
    original=certify.summarize(base)
    now=certify.summarize(root)
    assert prev['runtime']==original['runtime']
    assert prev['bytes']==now['bytes'] and prev['model']==now['model']
    assert runtime(root)==now['files']
    expected={name:code for name,code in original['entries'].items() if name not in certify.LOCAL}
    for name,payload in overlay.projected(base).items():
        expected[name]=hashlib.sha256(payload).hexdigest()
    assert expected=={name:v for name,v in now['entries'].items() if name not in certify.LOCAL}
    assert (root/'MORAI-Polish.exe').read_bytes().startswith(b'MZ')
    assert (root/'preview.png').read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    scripts={s:digest(HERE/s)for s in CODE}
    return dict(version=VERSION,previous=D['previous'],bytes=now['bytes'],model=now['model'],files=now['files'],
                runtime=now['runtime'],count=len(now['entries']),code=scripts,selection=selection,
                rules=scripts['trial.json'],legacy=fingerprint(prev))


def engine(w,root,full=False):
    stored=load(w/APP)
    assert stored==build(w,root,full)
    return stored


def complete(w,root,full=False,parent=None):
    import newtext as words
    record=engine(w,root)
    fresh={k:old.observations(w,k,full)for k in GROUPS}
    clips=[v for k in GROUPS for v in data(w,k)]
    hashes={v['sha256'] for v in clips}
    assert len(hashes)==len({h(v['expected']) for v in clips})==len(clips)==sum(v['n']for v in fresh.values())
    book,additional=[load(words.path(w,k)) for k in words.NEW]
    for k,proof in zip(words.NEW,(book,additional),strict=True):
        assert proof['engine']==digest(w/APP) and proof['task']==digest(HERE/(k+'.json'))
    if full:
        if parent is None:
            raise ValueError('Supply --parent')
        assert book==words.inventory(w,parent)
        assert additional==words.inventory(w,parent,D['extra'])
        (seen,waves,intervals),fragments,proof=audio.exclusion(w,parent)
        assert all(load(w/k/'summary.json')['guard']==proof for k in GROUPS)
        assert not hashes.intersection(waves)
        assert not {h(t['expected']) for t in clips}.intersection(seen)
        for k,parts in audio.SETS.items():
            assert all(sum(v['source']=='SpeechIO-'+g for v in data(w,k))==audio.PER for g in parts)
            for row in data(w,k):
                subset=audio.tokens(row['expected'])
                assert subset.isdisjoint(fragments)
                fragments.update(subset)
        for row in data(w,audio.NEAR):
            assert not any(a<row['stop'] and row['start']<b for a,b in intervals[row['session']])
    return dict(record,engine=digest(w/APP),audio=fresh,capture=fingerprint(sorted(hashes)),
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
