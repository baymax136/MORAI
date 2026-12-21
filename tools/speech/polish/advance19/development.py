"""Replay the sealed third round as development data, without relabeling it."""
from pathlib import Path
import argparse
import sys
import numpy as np

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from seal_release import VERSION, THIRD
from voice_metrics import identity
import ratings as old
from field19 import data,digest,load,fingerprint
from trialgate19 import once,revisions
from clustercheck19 import SEED,REPEATS
from turn_check import compare

LABELS='4abab785ea70612732c0942dfebf2798e27bb51f86bfea6b62d9ed4380444267'


def evaluate(a):
    w=a.work
    a.version=VERSION
    a.proof=w/'proof1293.json'
    latest,spec,proof=identity(w,a.root,VERSION)
    assert digest(w/'quality-lock.json')==latest['previous']==THIRD
    book=load(w/'quality-lock.json')
    keys=old.verify(w,book,LABELS)
    rng=np.random.default_rng(SEED)
    groups,metadata,cases={},{},{}
    turns={}
    for name in old.NAMES:
        rows,info,limited=old.fresh(w,VERSION,name,book,spec,proof)
        groups[name]=old.group(w,name,rows,limited,rng)
        metadata[name],cases[name]=info,rows
        if name==old.D['diagnostic']:
            vals,packets=revisions(a,name,info,spec)
            turns=compare(rows,data(w,name),keys,old.outcome,vals)
            turns['stages']=fingerprint(packets)
        print('checked',name,len(rows),len(limited),flush=True)
    return dict(version=VERSION,script=digest(Path(__file__)),lock=digest(w/'advance-lock.json'),
                previous=THIRD,developmentOnly=True,files=spec['files'],sources=metadata,
                panels=old.summaries(groups),ears=old.ears(w,cases),labels=LABELS,turns=turns,
                seed=SEED,repeats=REPEATS,stratifiedByPanel=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    a=p.parse_args()
    once(a.output,evaluate(a))
