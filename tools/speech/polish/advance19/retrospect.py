"""Audit previous recordings and listening labels as development checks only."""
from pathlib import Path
import argparse
import sys
import numpy as np

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from seal_release import VERSION,checked
from voice_metrics import identity
from field19 import data,digest,load,fingerprint
from trialgate19 import once,paired,revisions
from clustercheck19 import SEED,REPEATS
import gate as previous
import more_check
import turn_check
import voice_check
import regression19


def historical_panel(a,spec,proof,book):
    rng=np.random.default_rng(SEED)
    groups,metadata,rows={},{},{}
    for name in previous.NAMES:
        items,info,limited=voice_check.fresh(a.work,a.version,name,book,spec,proof)
        groups[name]=voice_check.group(a.work,name,items,limited,rng)
        rows[name],metadata[name]=items,info
    return dict(sources=metadata,panels=voice_check.summaries(groups),ears=voice_check.ears(a.work,rows),
                seed=SEED,repeats=REPEATS,stratifiedByPanel=True)


def repairs(a,spec,proof,book):
    results={}
    for name in (previous.D['diagnostic'],turn_check.key.EXTRA,'finaloral19'):
        labels,check=turn_check.read_labels(a,name)
        if name=='finaloral19':
            rows,info=paired(a,name,spec,proof)
        else:
            rows,info,_=voice_check.fresh(a.work,a.version,name,book,spec,proof)
        values,packets=revisions(a,name,info,spec)
        scores=turn_check.compare(rows,data(a.work,name),labels,check,values)
        scores.update(labels=turn_check.FILES[name],sources=fingerprint(info),stages=fingerprint(packets))
        results[name]=scores
    return dict(assistantOnly=True,panels=results)


def replay(a):
    a.version=VERSION
    a.lock,a.proof=a.work/'shipLock19.json',a.work/'proof1293.json'
    current,spec,proof=identity(a.work,a.root,a.version)
    book=dict(load(a.work/'review-lock.json'),model=spec['model'])
    if a.task=='combined':
        result=historical_panel(a,spec,proof,book)
    elif a.task=='oral':
        result=repairs(a,spec,proof,book)
    elif a.task=='blocks':
        result=more_check.split(a,spec,proof)
    elif a.task=='prior':
        result=more_check.old(a,spec,proof)
    elif a.task=='history':
        result=regression19.speech(a,spec,proof)
        assert result['synthetic']==regression19.TTS
        result['synthetic']=list(result['synthetic'])
    else:
        import partscore19
        fn=partscore19.partitions if a.task=='previous-split' else partscore19.continuous
        result=fn(a,spec,proof)
    return dict(version=a.version,task=a.task,script=digest(Path(__file__)),files=spec['files'],
                lock=digest(a.work/'advance-lock.json'),previous=current['previous'],developmentOnly=True,
                **{k:v for k,v in result.items() if k!='developmentOnly'})


if __name__=='__main__':
    q=argparse.ArgumentParser(description=__doc__)
    q.add_argument('work',type=Path)
    q.add_argument('root',type=Path)
    q.add_argument('task',choices=['prior','combined','oral','blocks','history','previous-split','continuous'])
    q.add_argument('out',type=Path)
    a=q.parse_args()
    once(a.out,replay(a))
    print(a.task,digest(a.out))
