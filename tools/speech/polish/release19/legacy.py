"""Re-evaluate historical conditions with the desktop runtime. Never pool overlapping sets."""
import argparse
from pathlib import Path
import sys
HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))

from lock_trial import VERSION, LOCK
from metrics import versions, verify_modes
import retrospect
import regression19
import partscore19
from field19 import load, data, digest, fingerprint
from trialgate19 import once, paired

TASKS=('prior','combined','oral','blocks','history','previous-split','continuous','archive','third')


def oral(a,spec,proof,book):
    turns=retrospect.turn_check
    results={}
    for name in (retrospect.previous.D['diagnostic'],turns.key.EXTRA,'finaloral19'):
        labels,check=turns.read_labels(a,name)
        if name=='finaloral19':
            rows,info=paired(a,name,spec,proof)
        else:
            rows,info,_=retrospect.voice_check.fresh(a.work,a.version,name,book,spec,proof)
        values,packets=verify_modes(a.work,a.version,name,info,spec)
        scores=turns.compare(rows,data(a.work,name),labels,check,values)
        scores.update(labels=turns.FILES[name],sources=fingerprint(info),stages=fingerprint(packets))
        results[name]=scores
    return dict(assistantOnly=True,panels=results)


def archive(a,spec,proof):
    # Score the old recordings as soon as they are available. Recheck
    # the same result and its held-out identity in the complete rerun.
    from score19 import paired_data, matrix, tabulate
    from heldscore19 import strict
    from losscheck19 import stats
    w=a.work
    name='archive'
    rows,meta=paired_data(w,a.version,name)
    assert meta['model']==spec['model'] and meta['files']==spec['files']
    assert meta['script']==spec['evaluators']['bench19.py'] and len(rows)==1100
    previous=load(w/'baseline'/(name+'-1.8.json'))
    worker=load(w/'baseline'/(name+'-4B.json'))
    assert previous['model']['checkpoint']==proof['inputs']['previous']
    assert worker['model']==proof['inputs']['worker']
    limited=[k for k,v in enumerate(worker['results']) if v.get('capped')]
    assert all(rows[i]['output']['4B']==rows[i]['input'] for i in limited)
    for line in rows:
        for audit in (line['audit'],line['plain']):
            assert not any(v for k,v in audit.items() if
                           'fallback' in k.lower() or k in ('incompleteCheck','staleAudio','mismatch'))
    vec,flags=matrix(rows)
    result=tabulate(name,vec,flags,True)
    return dict(inputs={name:meta},panels={name:dict(**result,strict=strict(rows),
                surface=stats(rows),capped=len(limited))})


def third(a,spec,proof):
    """Verify, then replay the original third-round intent annotations."""
    import importlib.util
    import numpy as np
    from clustercheck19 import SEED,REPEATS
    path=HERE.parent/'advance19'/'development.py'
    module=importlib.util.spec_from_file_location('advance_development',path)
    prev=importlib.util.module_from_spec(module)
    module.loader.exec_module(prev)
    import bind_intent
    w=a.work
    old=prev.old
    book=load(w/'quality-lock.json')
    assert digest(w/'quality-lock.json')==prev.THIRD==load(w/'advance-lock.json')['previous']
    script=HERE.parent/'quality19'/'listening.py'
    assert digest(script)==book['code']['listening.py']
    entry=importlib.util.spec_from_file_location('prior_listening',script)
    helper=importlib.util.module_from_spec(entry)
    entry.loader.exec_module(helper)
    previous=bind_intent.listening
    try:
        bind_intent.listening=helper
        keys=old.verify(w,book,prev.LABELS)
    finally:
        bind_intent.listening=previous
    rng=np.random.default_rng(SEED)
    groups,metadata,cases={},{},{}
    for name in old.NAMES:
        rows,info,limited=old.fresh(w,a.version,name,dict(book,model=spec['model']),spec,proof)
        groups[name]=old.group(w,name,rows,limited,rng)
        metadata[name],cases[name]=info,rows
        if name==old.D['diagnostic']:
            outputs,packets=verify_modes(w,a.version,name,info,spec)
            turns=prev.compare(rows,data(w,name),keys,old.outcome,outputs)
            turns['stages']=fingerprint(packets)
    return dict(sources=metadata,panels=old.summaries(groups),ears=old.ears(w,cases),
                labels=prev.LABELS,turns=turns,sourceLock=prev.THIRD,
                seed=SEED,repeats=REPEATS,stratifiedByPanel=True)


def replay(a):
    a.version=VERSION
    a.lock,a.proof=a.work/'shipLock19.json',a.work/'proof1293.json'
    current,spec=versions(a.work,a.root,a.version)
    proof=load(a.proof)
    assert digest(a.proof)==spec['evidence']
    book=dict(load(a.work/'review-lock.json'),model=spec['model'])
    if a.task=='combined':
        result=retrospect.historical_panel(a,spec,proof,book)
    elif a.task=='oral':
        result=oral(a,spec,proof,book)
    elif a.task=='blocks':
        result=retrospect.more_check.split(a,spec,proof)
    elif a.task=='prior':
        result=retrospect.more_check.old(a,spec,proof)
    elif a.task=='archive':
        result=archive(a,spec,proof)
    elif a.task=='third':
        result=third(a,spec,proof)
    elif a.task=='history':
        result=regression19.speech(a,spec,proof)
        assert result['synthetic']==regression19.TTS
        result['synthetic']=list(result['synthetic'])
        single=archive(a,spec,proof)
        for field in ('inputs','panels'):
            assert single[field]['archive']==result[field]['archive']
    else:
        fn=partscore19.partitions if a.task=='previous-split' else partscore19.continuous
        result=fn(a,spec,proof)
    return dict(version=a.version,task=a.task,script=digest(Path(__file__)),files=spec['files'],
                lock=digest(a.work/LOCK),previous=current['previous'],developmentOnly=True,
                **{k:v for k,v in result.items() if k!='developmentOnly'})


if __name__=='__main__':
    q=argparse.ArgumentParser(description=__doc__)
    q.add_argument('work',type=Path)
    q.add_argument('root',type=Path)
    q.add_argument('task',choices=TASKS)
    q.add_argument('out',type=Path)
    a=q.parse_args()
    once(a.out,replay(a))
    print(a.task,digest(a.out))
