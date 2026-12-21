"""Can listeners hear a missed phrase inside the actual displayed interval?

Use every timed item in the remaining WenetSpeech pool, up to a fixed cap.
Pair it with a uniformly chosen, equally long non-overlapping interval in
the same clip where possible. Shuffle all excerpts. Annotate only from
audio, before seeing labels, raw text or any polished output for these rows.

This is a literal, conservative listening diagnostic. The study is conditional
on a marker being displayed. It is not a population estimate, word-level
ground truth, or a measure of which speaker a sound belongs to.
"""
from pathlib import Path
from collections import Counter
import argparse,random
from field19 import fingerprint,digest,load,letters
from trialgate19 import once,paired,source,guard,parser,ROOMS
from blindlisten19 import listen
from maskpanel19 import draw
from listenpanel19 import inventory,flow
from attributed19 import copies
from score19 import HAN,align,exact_span

SEED=1906548
CAP=144
SCRIPT=Path(__file__).resolve()
PLAN='marker-clips.json'
NOTES='marker-notes.json'
LABELS='marker-binding.json'


def random_interval(a,b,total,rng):
    width=b-a
    lhs=max(0,a-width+1)
    rhs=max(0,total-b-width+1)
    if lhs+rhs==0:return None
    k=rng.randrange(lhs+rhs)
    pos=k if k<lhs else b+k-lhs
    assert pos+width<=a or b<=pos
    return [pos,pos+width]


def plan(a,lock,proof):
    excluded=flow(a.work)|{r['sha']for r in inventory(a,lock,proof)['items']}
    excluded.update(r['sha']for r in draw(a,lock,proof))
    pool=[]
    inputs={}
    for k in ROOMS:
        clips=source(a.work,k,lock)
        rows,inputs[k]=paired(a,k,lock,proof)
        for j,(row,clip)in enumerate(zip(rows,clips,strict=True)):
            h=row['audit']
            if not h.get('reviewMs')or clip['sha256']in excluded:continue
            dur=round(clip['seconds']*1000)
            lo,hi=h['reviewMs']
            assert 0<=lo<hi<=dur+1
            pool.append(dict(panel=k,row=j,ms=[lo,hi],sha=clip['sha256'],dur=max(dur,hi),
                 action='accepted'if h.get('accepted')else 'manual'if h.get('manual')else 'other'))
    rng=random.Random(SEED)
    rng.shuffle(pool)
    order=[]
    for item in pool[:CAP]:
        ref=random_interval(*item['ms'],item['dur'],rng)
        order.append(dict(item,target=True,paired=bool(ref)))
        if ref:order.append(dict(item,ms=ref,target=False,paired=True))
    rng.shuffle(order)
    return dict(pool=len(pool),items=order,seed=SEED,cap=CAP,excluded=len(excluded),
                order=fingerprint(order),inputs=fingerprint(inputs),lock=digest(a.lock),script=digest(SCRIPT))


def deletion_hits(ref,x,note):
    """Require a complete literal Han deletion run plus an adjacent match for strict."""
    note=letters(note)
    previous=align(ref,x)[1]
    at=align(ref,note)[1]
    results=set()
    i=0
    while i<len(ref):
        if previous[i]!=-1:
            i+=1
            continue
        j=i+1
        while j<len(ref)and previous[j]==-1:j+=1
        word=ref[i:j]
        if HAN.fullmatch(word):
            key='multi'if j-i>=2 else 'single'
            results.add(key+'AtInput')
            if exact_span(at,i,j):
                results.add(key+'Aligned')
                if copies(ref,word)==1 and word not in x:
                    results.add(key+'Distinct')
                    left=i>0 and at[i-1]>=0 and at[i-1]==at[i]-1
                    right=j<len(ref)and at[j]>=0 and at[j]==at[j-1]+1
                    if left or right:results.add(key+'Anchored')
        i=j
    return results


def check():
    r=random.Random(813)
    assert random_interval(4,10,12,r)is None
    assert random_interval(5,10,10,r)==[0,5]
    assert random_interval(0,5,10,r)==[5,10]
    for x in range(200):
        s=random_interval(400,700,1150,r)
        assert s[1]-s[0]==300 and s[0]>=0 and s[1]<=1150
    assert 'multiAnchored'in deletion_hits('打开项目清单','打开清单','开项目')
    assert deletion_hits('打开项目清单','打开清单','项目')=={'multiAtInput','multiDistinct','multiAligned'}
    assert deletion_hits('打开项目清单','打开清单','打开清单')=={'multiAtInput'}
    assert 'singleAnchored'in deletion_hits('要不要这个','要要这个','不要这')
    assert 'multiDistinct'not in deletion_hits('要看看看看','要看看','要看看看看')


def score(a,lock,proof,doc,notes):
    samples={k:paired(a,k,lock,proof)[0]for k in ROOMS}
    result={}
    controls={}
    for n,item in enumerate(doc['items']):
        row=samples[item['panel']][item['row']]
        ref,x=letters(row['expected']),letters(row['input'])
        flags=deletion_hits(ref,x,notes[str(n)])
        summary=Counter({k:1 for k in sorted(flags)})
        summary.update(n=1,totalMs=item['ms'][1]-item['ms'][0],clean=int(x==ref),
                       nonempty=int(bool(letters(notes[str(n)]))))
        if item['target']:
            for key in ('displayed',item['action']):
                result.setdefault(key,Counter()).update(summary)
        if item['paired']:
            key='target'if item['target']else 'control'
            result.setdefault(key,Counter()).update(summary)
            controls.setdefault(item['sha'],{})[key]=flags
    different={}
    for obj in controls.values():
        assert set(obj)=={'target','control'}
        for width in ('single','multi'):
            for cond in ('Aligned','Distinct','Anchored'):
                key=width+cond
                x,y=key in obj['target'],key in obj['control']
                cat='both'if x and y else 'targetOnly'if x else 'controlOnly'if y else 'neither'
                different.setdefault(key,Counter())[cat]+=1
    if controls:
        for k in ('n','totalMs','clean'):
            assert result['target'][k]==result['control'][k]
    return dict(results=result,paired=different,available=doc['pool'],cases=len(controls),seed=SEED,
                inputs=doc['inputs'],plan=doc['order'],method=digest(SCRIPT),lock=digest(a.lock),
                labels=digest(a.work/LABELS),assistantOnly=True)


def run(a):
    check()
    lock,proof=guard(a)
    if a.mode=='listen':
        doc=load(a.work/PLAN)
        assert doc['lock']==digest(a.lock)and doc['script']==digest(SCRIPT)
        assert fingerprint(doc['items'])==doc['order']
        print(listen(a.work,doc['items'],a.ids))
        return
    doc=plan(a,lock,proof)
    once(a.work/PLAN,doc)
    if a.mode=='plan':
        print(len(doc['items']),doc['order'])
        return
    notes=load(a.work/NOTES)
    assert set(notes)==set(map(str,range(len(doc['items']))))
    assert all(isinstance(z,str)and len(z)<=150 for z in notes.values())
    once(a.work/LABELS,dict(plan=digest(a.work/PLAN),notes=fingerprint(notes)))
    if a.mode=='seal':
        print(digest(a.work/LABELS))
        return
    assert a.tag and a.tag==digest(a.work/LABELS)
    summary=score(a,lock,proof,doc,notes)
    once(a.output,summary)
    print(summary['results'])


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('mode',choices=['plan','listen','seal','score'])
    p.add_argument('ids',nargs='*',type=int)
    p.add_argument('--tag')
    run(p.parse_args())
