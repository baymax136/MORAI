"""Put the unmodified 4B worker after the same acoustic verification.

Diagnostic cascade only. The primary comparison independently feeds the
Qwen draft to each system. Reuse a control only for byte-identical input
at the exact same utterance index. Record all bounded worker failures.
"""
from pathlib import Path
import argparse
from field19 import digest,load,fingerprint
from trialgate19 import parser,guard,paired,PANELS,ROOMS,once
from bounded19 import exclusive,run_batch
from score19 import matrix,aggregate
from heldscore19 import strict,join_strict


def execute(a,todo,control):
    cache=a.work/'matched'/a.version/'after-audio.json'
    check=dict(control=control,source=fingerprint(todo),lock=digest(a.lock))
    if not cache.exists():
        data={}
        if todo:
            with exclusive(a.work):
                for offset in range(0,len(todo),384):
                    jobs={str(i):v for i,(_,_,v)in enumerate(todo[offset:offset+384],offset)}
                    batch={k:v for k,v in jobs.items()if v.strip()}
                    answer=run_batch(a,control,batch)if batch else {}
                    for key,x in jobs.items():
                        val=answer[key]if x.strip()else dict(text='')
                        data[key]=[val['text'],int(bool(val.get('capped')))]
        staged=[data[str(i)]for i in range(len(todo))]
        once(cache,dict(**check,answers=staged,results=fingerprint(staged)))
    doc=load(cache)
    assert all(doc[k]==v for k,v in check.items())
    values=doc['answers']
    assert doc['results']==fingerprint(values) and len(todo)==len(values)
    assert all(not capped or out==todo[j][2]for j,(out,capped)in enumerate(values))
    return values


def evaluate(keys,panels):
    records=[v for k in keys for v in panels[k]['vector']]
    totals=aggregate(records)
    return dict(n=len(records),metrics=totals,
            sameRows=sum(panels[k]['unchanged']for k in keys),
            freshRows=sum(panels[k]['changed']for k in keys),
            reusedCap=sum(panels[k]['oldCap']for k in keys),
            freshCap=sum(panels[k]['newCap']for k in keys),
            strict=join_strict([panels[k]['strict']for k in keys]),
            lowerErrorThanCascade=sum(v['auto']['edits']<v['verified4B']['edits']for v in records),
            higherErrorThanCascade=sum(v['auto']['edits']>v['verified4B']['edits']for v in records))


def run(a):
    lock,proof=guard(a)
    control=proof['inputs']['worker']
    assert load(a.parent/'corpus18.json')['sayit']==control
    todo=[];groups={};inputs={};stored={}
    for key in PANELS:
        rows,info=paired(a,key,lock,proof)
        stored[key]=rows
        base=load(a.work/'baseline'/(key+'-4B.json'))
        assert control==base['model']
        changes=old=0
        for row in rows:
            k=row['id'];out=row['output']
            assert base['results'][k]['text']==out['4B']
            if row['input']==out['auto']:
                out['verified4B']=out['4B']
                old+=int(bool(base['results'][k].get('capped')))
            else:
                todo.append([key,k,out['auto']])
                changes+=1
        inputs[key]=dict(n=len(rows),acoustic=info['predictions']['auto'],raw=info['inputs'],
                         control=info['predictions']['4B'])
        groups[key]=dict(changed=changes,unchanged=len(rows)-changes,oldCap=old,newCap=0)
    new=execute(a,todo,control)
    for (key,i,x),(v,cap) in zip(todo,new,strict=True):
        row=stored[key][i]
        assert row['id']==i and row['output']['auto']==x
        row['output']['verified4B']=v
        groups[key]['newCap']+=cap
    for key,rows in stored.items():
        inputs[key]['cascade']=fingerprint([r['output']['verified4B']for r in rows])
        for row in rows:
            row['output']={k:row['output'][k]for k in ('Qwen','1.8','4B','auto','verified4B')}
        groups[key].update(vector=matrix(rows)[0],strict=strict(rows))
    scores={k:evaluate([k],groups)for k in PANELS}
    scores.update(wenet=evaluate(ROOMS,groups),combined=evaluate(PANELS,groups))
    for k,obj in scores.items():
        assert obj['sameRows']+obj['freshRows']==obj['n']
        print(k,obj['freshRows'],obj['freshCap'],obj['reusedCap'],[(a,z['cer'],z['damage'])for a,z in obj['metrics'].items()],flush=True)
    once(a.output,dict(lock=digest(a.lock),script=digest(Path(__file__)),worker=control,panels=scores,
                       records=inputs,replayed=len(todo),inputs=fingerprint(todo),outputs=fingerprint(new)))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    for name in ('parent','root','sayit'):p.add_argument(name,type=Path)
    a=p.parse_args()
    if not a.output:p.error('Expected --output')
    run(a)
