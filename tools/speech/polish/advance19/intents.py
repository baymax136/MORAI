"""Bind oral repairs after reference-first listening, before scoring any outputs."""
from pathlib import Path
import argparse
import re
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from seal_release import D,NAMES,VERSION,checked
import earcheck19
import audition as listening
from field19 import data,h,fingerprint,digest,load
from trialgate19 import once
from turnlabels import outcome


def spoken(w):
    panel=D['diagnostic']
    path=w/'advance-turn-notes.json'
    notes=load(path)
    corpus=data(w,panel)
    assert set(notes)==set(str(i) for i in range(len(corpus)))
    rows=[]
    for i,clip in enumerate(corpus):
        note=notes[str(i)]
        entry=dict(id=i,ref=h(clip['expected']),pcm=clip['sha256'])
        if type(note)==str:
            assert note in ('hold','ambiguous')
            entry.update(group=note)
        else:
            assert len(note)==2 and all(type(q)==list and q for q in note)
            assert all(type(s)==str and 0<len(s)<=96 and not re.search(s,'') for pair in note for s in pair)
            entry.update(group='repair',required=note[0],obsolete=note[1])
            if outcome(clip['expected'],entry)!=(True,True):raise ValueError(f'Invalid reference key at row {i}')
        rows.append(entry)
    return dict(panel=panel,lock=digest(w/'advance-lock.json'),notes=digest(path),
                script=digest(Path(__file__)),cases=rows,assistantOnly=True,
                order=fingerprint([r['pcm'] for r in rows]))


def seal(w,release):
    assert release['version']==VERSION
    listing=w/'advance-ears.json'
    plan=load(listing)
    assert plan==listening.plan(w,release)
    earcheck19.ORDER=NAMES
    flags=earcheck19.bind(w,plan['items'],listing,load(w/'advance-words.json'))
    assert flags==load(w/'advance-heard.json') and plan['order']==flags['order']
    turns=spoken(w)
    return dict(lock=digest(w/'advance-lock.json'),ears=digest(listing),words=digest(w/'advance-words.json'),
                heard=digest(w/'advance-heard.json'),intent=fingerprint(turns),code=digest(Path(__file__)),
                order=plan['order'],assistantOnly=True)


def verify(w,release,key):
    dest=w/'advance-codes.json'
    if digest(dest)!=key:raise ValueError('Different listening or intent labels')
    assert load(dest)==seal(w,release)
    return spoken(w)['cases']


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('root',type=Path)
    args=p.parse_args()
    w=args.work
    doc=seal(w,checked(w,args.root))
    once(w/'advance-codes.json',doc)
    print(digest(w/'advance-codes.json'),flush=True)
