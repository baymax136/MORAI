"""Seal the desktop build and inputs independently, ahead of reading any outcomes."""
import argparse
from pathlib import Path
import hashlib
import sys

HERE=Path(__file__).resolve().parent
POLISH=HERE.parent
sys.path.extend(str(p) for p in (HERE,POLISH/'advance19',POLISH/'review19',POLISH/'quality19'))
from field19 import load,digest,fingerprint,raw,data
import desk
import certify
import seal_release as previous
from bench19 import runtime
from record19 import load_run
from trialgate19 import once

D=load(HERE/'validation19.json')
NAMES=tuple(D['data'])
VERSION=D['run']
APP='desktop-engine.json'
LOCK='desktop-lock.json'
CODE=(*desk.ENGINE,'desk.py','early.py','quickview.cs.in','rooms.py','roomsource.py','rooms19.json',
      'validation19.json','lock_trial.py','certify.py','negative.py','speed_release.py',
      'listening.py','metrics.py','written_set.py','legacy.py','test_math.py','test_context.py','timed_controls.py')


def selected(w):
    records={}
    for name,(src,n,hashcode) in D['data'].items():
        folder=w/name
        assert digest(folder/'summary.json')==hashcode
        s=load(folder/'summary.json')
        assert s['total']==n and s['prior']==D['previous'] and s['method']==digest(HERE/src)
        assert s['source']==digest(HERE/'rooms19.json') and name==s['role']
        assert s['manifest']==fingerprint(data(w,name))
        records[name]=hashcode
    return records


def build(w,root,full=False):
    if not __debug__:raise RuntimeError('Enable assertions')
    assert digest(w/'advance-lock.json')==D['previous']
    old=load(w/'advance-lock.json')
    assert old['version']==D['base']
    base=w/'e1744'
    if full:
        assert previous.checked(w,base,True)==old
    before=certify.summarize(base)
    now=certify.summarize(root)
    assert before['runtime']==old['runtime']
    assert old['model']==now['model'] and old['bytes']==now['bytes']
    assert runtime(root)==now['files']
    expected={k:v for k,v in before['entries'].items() if k not in certify.LOCAL}
    for name,value in desk.projected(base).items():
        expected[name]=hashlib.sha256(value).hexdigest()
    assert expected=={k:v for k,v in now['entries'].items() if k not in certify.LOCAL}
    assert (root/'MORAI-Polish.exe').read_bytes().startswith(b'MZ')
    assert (root/'preview.png').read_bytes().startswith(b'\x89PNG\r\n\x1a\n')
    registry={n:digest(HERE/n)for n in CODE}
    core=load(w/'shipLock19.json')
    # Preserve the exact evaluator implementations inherited from all earlier stages.
    known={'v19':core['evaluators'],'advance19':old['code'],
           'review19':load(w/'review-lock.json')['code'],'quality19':load(w/'quality-lock.json')['code']}
    for area,entries in known.items():
        for file,hashcode in entries.items():
            assert digest(POLISH/area/file)==hashcode,(area,file)
    for area,name in [('v19','earcheck19.py'),('v19','clustercheck19.py'),('v19','styles19.py'),
                      ('v19','compare_written19.py'),('v19','voice19.py'),('v19','heldscore19.py'),
                      ('v19','written19.py'),('v19','attributed19.py')]:
        registry['../'+area+'/'+name]=digest(POLISH/area/name)
    return dict(version=VERSION,previous=D['previous'],model=now['model'],bytes=now['bytes'],
                files=now['files'],runtime=now['runtime'],count=len(now['entries']),code=registry,
                selection=selected(w),rules=registry['validation19.json'],legacy=fingerprint(known))


def engine(w,root,full=False):
    reg=load(w/APP)
    assert reg==build(w,root,full)
    return reg


def observations(w,key,full):
    meta=load(w/key/'summary.json')
    manifest=data(w,key)
    n=meta['total']
    packet=load_run(w,key,'whole')
    scripts=[v['heard']for v in packet['rows']]
    assert n==len(scripts)==len(manifest)
    assert all(len(v)==3 and all(type(s)==str for s in v)for v in scripts)
    assert packet['backend']==load(w/'proof1293.json')['inputs']['backend']
    assert packet['script']==digest(POLISH/'v19/record19.py')
    assert all(r['key']==clip['sha256']for r,clip in zip(packet['rows'],manifest,strict=True))
    assert meta['audio']==fingerprint([row['sha256']for row in manifest])
    assert meta['refs']==fingerprint([row['expected']for row in manifest])
    if full:
        length=sum(len(raw(w,t))for t in manifest)
        assert abs(length/32000.-meta['seconds'])<.01
    return dict(n=n,seconds=meta['seconds'],sessions=len(meta['sessions']),
                manifest=meta['manifest'],selection=digest(w/key/'summary.json'),
                labels=meta['refs'],observations=fingerprint(scripts),audio=packet['source'],
                backend=packet['backend'],inputs=fingerprint([s[0]for s in scripts]),
                source=digest(w/'observations'/(key+'-whole.json')))


def complete(w,root,full=False,parent=None):
    import written_set
    record=engine(w,root,False)
    audio={k:observations(w,k,full) for k in NAMES}
    clips=[row for k in NAMES for row in data(w,k)]
    hashes=[row['sha256']for row in clips]
    assert len(hashes)==len(set(hashes))==sum(v['n']for v in audio.values())
    assert len({v['session']for v in clips})==47
    if full:
        import rooms,roomsource
        seen,waves,proof=rooms.previous(w,roomsource.catalog()['files'])
        from field19 import h
        assert not set(hashes).intersection(waves)
        assert not {h(z['expected']) for z in clips}.intersection(seen)
        assert all(proof==load(w/k/'summary.json')['previous'] for k in NAMES)
    written=load(written_set.path(w))
    assert written['engine']==digest(w/APP)
    assert written['task']==digest(HERE/(D['written']+'.json'))
    if full:
        if parent is None:raise ValueError('Supply --parent for the independent corpus audit')
        assert written==written_set.inventory(w,parent)
    return dict(record,engine=digest(w/APP),audio=audio,capture=fingerprint(sorted(hashes)),
                written=written['content'],textInputs=digest(written_set.path(w)))


def checked(w,root,full=False,parent=None):
    record=load(w/LOCK)
    assert record==complete(w,root,full,parent)
    return record


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('command',choices=['engine','inputs','check','verify-engine'])
    p.add_argument('work',type=Path)
    p.add_argument('model',type=Path)
    p.add_argument('--full',action='store_true')
    p.add_argument('--parent',type=Path)
    a=p.parse_args()
    w=a.work
    if a.command=='engine':
        doc=build(w,a.model,True)
        once(w/APP,doc)
    elif a.command=='verify-engine':
        doc=engine(w,a.model,a.full)
    elif a.command=='inputs':
        doc=complete(w,a.model,True,a.parent)
        once(w/LOCK,doc)
    else:
        doc=checked(w,a.model,a.full,a.parent)
    print(digest(w/(LOCK if a.command in ('inputs','check') else APP)),doc['runtime'],doc['bytes'],doc['count'])
