"""Select and bind listening and intent checks before querying any comparison results."""
from pathlib import Path
import argparse
import random
import re
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from lock_trial import checked,LOCK,VERSION,D,NAMES
from field19 import load,digest,h,data,fingerprint,letters
from trialgate19 import once
from attributed19 import gaps
from record19 import load_run
from turnlabels import outcome
import earcheck19


def select(work):
    samples=[]
    rng=random.Random(D['seed'])
    for name in NAMES:
        candidates=[]
        source=load_run(work,name,'whole')
        for i,(clip,row)in enumerate(zip(data(work,name),source['rows'],strict=True)):
            ref=letters(clip['expected'])
            base=letters(row['heard'][0])
            distance,positions=gaps(ref,base)
            if positions:
                a,b=positions[0] if len(positions)==1 else rng.choice(positions)
            elif not distance and re.fullmatch('[一-鿿]{8,80}',ref):
                length=rng.choice([2,2,3,4])
                a=rng.randrange(len(ref)-length+1)
                b=a+length
                if ref.count(ref[a:b])!=1:
                    continue
            else:
                continue
            end=round(clip['seconds']*1000)
            center=round((a+b)*end/(2*len(ref)))
            width=min(end,6850)
            start=min(max(0,center-width//2),end-width)
            z=dict(panel=name,row=i,role='gap' if positions else 'intact',sha=clip['sha256'],
                   interval=[a,b],ms=[start,start+width])
            (samples if positions else candidates).append(z)
        samples.extend(rng.sample(candidates,min(len(candidates),12 if name in D['primary'] else 8)))
    assert len(samples)==len({v['sha'] for v in samples})
    rng.shuffle(samples)
    return dict(lock=digest(work/LOCK),method=digest(Path(__file__)),
                criteria=digest(Path(earcheck19.__file__)),items=samples,order=fingerprint(samples),
                seed=D['seed'],version=VERSION)


def heard(w,plan):
    notes=load(w/'desktop-words.json')
    assert all(isinstance(s,str) and s.strip() for s in notes.values())
    previous=earcheck19.ORDER
    try:
        earcheck19.ORDER=NAMES
        v=earcheck19.bind(w,plan['items'],w/'desktop-ears.json',notes)
    finally:
        earcheck19.ORDER=previous
    assert v['order']==plan['order']
    return v


def spoken(w):
    path=w/'desktop-turn-notes.json'
    notes=load(path)
    rows=[]
    panel=D['diagnostic']
    corpus=data(w,panel)
    assert set(notes)=={str(i)for i in range(len(corpus))}
    for i,clip in enumerate(corpus):
        entry=dict(id=i,ref=h(clip['expected']),pcm=clip['sha256'])
        val=notes[str(i)]
        if isinstance(val,str):
            assert val in ('hold','ambiguous')
            entry.update(group=val)
        else:
            assert len(val)==2 and all(type(v)==list and v for v in val)
            assert all(type(s)==str and 0<len(s)<=96 and not re.search(s,'')for words in val for s in words)
            entry.update(group='repair',required=val[0],obsolete=val[1])
            if outcome(clip['expected'],entry)!=(True,True):
                raise ValueError(f'Invalid reference key at row {i}')
        rows.append(entry)
    return dict(panel=panel,lock=digest(w/LOCK),script=digest(Path(__file__)),notes=digest(path),
                order=fingerprint([r['pcm']for r in rows]),cases=rows,assistantOnly=True)


def labels(w):
    plan=select(w)
    assert load(w/'desktop-ears.json')==plan
    assert load(w/'desktop-heard.json')==heard(w,plan)
    return dict(lock=digest(w/LOCK),ears=digest(w/'desktop-ears.json'),
                words=digest(w/'desktop-words.json'),heard=digest(w/'desktop-heard.json'),
                intent=fingerprint(spoken(w)),code=digest(Path(__file__)),
                order=plan['order'],assistantOnly=True)


def verify(w,stamp):
    path=w/'desktop-codes.json'
    if digest(path)!=stamp:raise ValueError('Listening or intent key changed')
    assert load(path)==labels(w)
    return spoken(w)['cases']


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('model',type=Path)
    p.add_argument('command',choices=['select','bind','seal'])
    a=p.parse_args()
    w=a.work
    checked(w,a.model)
    plan=select(w)
    test=w/'desktop-ears.json'
    if a.command=='select':
        once(test,plan)
    elif a.command=='bind':
        assert plan==load(test)
        test=w/'desktop-heard.json'
        once(test,heard(w,plan))
    else:
        test=w/'desktop-codes.json'
        once(test,labels(w))
    print(len(plan['items']),digest(test))
