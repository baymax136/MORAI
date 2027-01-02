"""Post-study listening audit of every default content change on short clips.

Run after other listening notes are sealed. Compare only pairs of distinct
normalized strings, in random order, with no source transcript shown. Previously
auditioned clips may recur. This is an engineering review by one assistant.
It cannot substitute for an independent human panel or accuracy measurement.

Choices A and B prefer the audible reading of that member. Append ! for a
material change to the speaker, proposition, number, condition, entity or
negation. Use = for equal fidelity and ? for insufficient evidence. No
preference is awarded for improved style alone.
"""
from pathlib import Path
from collections import Counter
import argparse,random
from field19 import load,digest,fingerprint,letters
from trialgate19 import guard,parser,once,paired,source,PANELS
from blindlisten19 import listen
from score19 import align

SEED=1904867
PLAN='changes-in-order.json'
NOTES='changes-by-ear.json'
REQUIRED=('last-bound.json','intent-last-labels.json','flowtrial-third/manual.json',
          'marker-binding.json','masked-ratings.json')


def plan(a,lock,proof):
    before={k:digest(a.work/k)for k in REQUIRED}
    rng=random.Random(SEED)
    items=[]
    inputs={}
    counts={}
    for k in PANELS:
        clips=source(a.work,k,lock)
        rows,inputs[k]=paired(a,k,lock,proof)
        for j,(clip,r)in enumerate(zip(clips,rows,strict=True)):
            x=r['input']
            ref,base=map(letters,(r['expected'],x))
            d=align(ref,base)[0]
            seen={}
            for m in ('auto','text'):
                y=r['output'][m]
                z=letters(y)
                counts.setdefault(m,Counter()).update(n=1,raw=int(y!=x),content=int(z!=base))
                if z==base:continue
                if z in seen:
                    seen[z]['systems'].append(m)
                    continue
                index=rng.randrange(2)
                entry=dict(panel=k,row=j,ms=[0,round(clip['seconds']*1000)],sha=clip['sha256'],
                           systems=[m],inputIndex=index,strings=[y,x]if index else[x,y],
                           clean=d==0,delta=align(ref,z)[0]-d)
                seen[z]=entry
                items.append(entry)
    rng.shuffle(items)
    return dict(order=fingerprint(items),items=items,counts=counts,before=before,inputs=fingerprint(inputs),
                seed=SEED,lock=digest(a.lock),code=digest(Path(__file__)))


def score(doc,decisions):
    assert set(decisions)==set(map(str,range(len(doc['items']))))
    results={}
    for j,r in enumerate(doc['items']):
        label=decisions[str(j)]
        assert label in ('A','B','A!','B!','=','?'),j
        q=label[0]
        diff=r['delta']
        result=('unclear' if q=='?'else 'equal'if q=='='else
                'loss' if 'AB'.index(q)==r['inputIndex']else 'gain')
        for k in r['systems']:
            stats=results.setdefault(k,Counter())
            stats.update(n=1,clean=int(r['clean']),higherCer=int(diff>0),lowerCer=int(diff<0))
            stats[result]+=1
            stats[('worse/'if diff>0 else 'better/'if diff<0 else 'tied/')+result]+=1
            if label.endswith('!'):stats['material/'+result]+=1
            if r['clean']:stats['clean/'+result]+=1
    for k,v in doc['counts'].items():
        assert v['content']==results.get(k,{}).get('n',0)
    return results


def run(a):
    lock,proof=guard(a)
    f=a.work/PLAN
    if a.mode=='show':
        q=load(f)
        assert q['lock']==digest(a.lock) and fingerprint(q['items'])==q['order']
        for j in a.ids:
            print(j,*q['items'][j]['strings'],sep='\t')
        print('PCM64'+listen(a.work,q['items'],a.ids))
        return
    q=plan(a,lock,proof)
    once(f,q)
    if a.mode=='plan':
        print(len(q['items']),q['order'])
        return
    notes=load(a.work/NOTES)
    results=score(q,notes)
    once(a.output,dict(proof={k:v for k,v in q.items()if k!='items'},notes=fingerprint(notes),
                       results=results,independent=False,assistantOnly=True))
    print(results)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('mode',choices=['plan','show','seal'])
    p.add_argument('ids',nargs='*',type=int)
    run(p.parse_args())
