"""Independent authored evaluation and paired replay of text regression suites."""
from collections import Counter
from contextlib import contextmanager, nullcontext
from pathlib import Path
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from lock_trial import VERSION,D,APP,LOCK,engine,checked
from field19 import load,digest,fingerprint,h
from trialgate19 import once
import written19 as core
from compare_written19 import outputs,tables
from written_check import TASKS
import written_pair
import text_protocol
import unseen
import negative
import test_context

NAME=D['written']


@contextmanager
def panel():
    before=core.HERE
    try:
        core.HERE=HERE
        yield
    finally:
        core.HERE=before


def path(w):
    return w/'desktop19/written'/(NAME+'.lock.json')


def batches(w):
    return [(w/'desktop19',panel,[NAME]),(w/'fourth19',unseen.panel,[unseen.NAME]),
            (w/'qa19',text_protocol.panel,[text_protocol.NAME]),(w,written_pair.panel,[written_pair.NAME]),
            (w,nullcontext,TASKS)]


def inventory(w,parent):
    def hashes(rows):
        return {h(r[k])for r in rows for k in ('input','expected')}
    with panel():
        rows=core.authored(NAME)
    tests=hashes(rows)
    assert len(rows)>=300 and NAME.endswith('19')
    groups=dict(Counter(z['group']for z in rows))
    assert groups['intact']==groups['semantic']+sum(n for k,n in groups.items() if k.startswith('gap'))
    assert groups['revision']>=50 and groups['contrast']+groups['preserve']>=60
    assert all(x['input'].strip() and x['expected'].strip() for x in rows)
    other={}
    for root,context,prior in batches(w)[1:]:
        with context():
            for k in prior:
                other[k]=len(tests&hashes(core.tests(parent,k)))
    for k,v in core.history(parent).items():
        other.setdefault(k,len(tests&hashes(v)))
    other['stress']=len(tests&{h(v[1])for v in negative.cases()})
    tests_other=set()
    for k,x,s,terms in test_context.examples():
        tests_other.update(h(v)for v in (x,s+x)if v)
    other['adversarialContext']=len(tests&tests_other)
    extra={p.name[:-10]for p in (w/'written').glob('*19.lock.json')}-set(other)
    for k in sorted(extra):
        other[k]=len(tests&hashes(core.tests(parent,k)))
    training={}
    for k in [*core.REGISTRIES,'round5/text-revision','dual4']:
        registry=load(w/k/'registry.json')
        training[k]=len(tests&set(sum(registry.values(),[])))
    assert not any(training.values()) and not any(other.values()),(training,other)
    return dict(engine=digest(w/APP),task=digest(HERE/(NAME+'.json')),content=fingerprint(rows),
                counts=groups,n=len(rows),previous=other,training=training,hashes=len(tests),
                inputs=fingerprint([r['input'] for r in rows]))


def report(a,seal):
    w=a.work
    previous=load(w/'advance-written.json')['panels']
    fourth=load(w/'advance-lock.json')
    baseline=load(w/'proof1293.json')['inputs']
    record=inventory(w,a.parent)
    assert record==load(path(w))
    panels={}
    for root,context,prior in batches(w):
        for task in prior:
            fresh=task==NAME
            reports={}
            for version,identity in ((D['base'],fourth),(VERSION,seal)):
                run=argparse.Namespace(parent=a.parent,work=root,version=version)
                with context():
                    rows,proof=outputs(run,task)
                assert proof['1.9']['info']['scripts']==identity['files']
                assert proof['1.9']['info']['checkpoint']==identity['model']
                assert proof['4B']['info']==baseline['worker']
                assert proof['1.8']['info']['checkpoint']==baseline['previous']
                if fresh:
                    assert proof['content']==seal['written'] and proof['inputs']==record['inputs']
                else:
                    prev=previous[task]['runs'][D['base']]['proof']
                    for label in ('content','inputs','1.8','4B'):
                        assert proof[label]==prev[label]
                reports[version]=dict(proof=proof,metrics=tables(rows))
            for label in ('content','inputs','1.8','4B'):
                assert reports[D['base']]['proof'][label]==reports[VERSION]['proof'][label]
            panels[task]=dict(heldOut=fresh,runs=reports)
            print('verified',task,len(rows),flush=True)
    return dict(script=digest(Path(__file__)),lock=digest(w/LOCK),panels=panels)


def offer_scores(a,seal):
    """Test read-only term review separately. A suggestion counts only after an exact splice."""
    from bench19 import runtime
    saved=a.task
    a.task='1.9'
    try:
        editor,_,source=core.load_editor(a)
    finally:
        a.task=saved
    from termreview19 import inspect
    assert runtime(a.model)==source['scripts']==seal['files']
    assert source['checkpoint']==seal['model']
    result={}
    for root,context,panels in batches(a.work):
        for task in panels:
            run=argparse.Namespace(parent=a.parent,work=root,version=VERSION)
            with context():
                rows,proof=outputs(run,task)
            assert source==proof['1.9']['info']
            if task==NAME:assert proof['content']==seal['written']
            counts=Counter()
            offers=[]
            for i,row in enumerate(rows):
                x=row['input']
                y=row['output']['1.9']
                exact=row['expected']
                gap=row['group'].startswith('gap')
                counts.update(n=1,gaps=int(gap),autoExact=int(gap and y==exact))
                if y!=x:continue
                hint=inspect(editor,x,'',())
                if not hint:continue
                a0,b=hint['location'],hint['donor']
                s,t=hint['shorter'],hint['longer']
                assert not hint['prior'] and 0<=a0<=len(x)-len(s) and 0<=b<=len(x)-len(t)
                assert x[a0:a0+len(s)]==s and x[b:b+len(t)]==t
                z=x[:a0]+t+x[a0+len(s):]
                counts.update(offered=1,helpful=int(gap and z==exact),unchangedInput=int(x==exact),
                              unsuitable=int(not gap or z!=exact))
                offers.append([i,hint])
            assert counts['helpful']+counts['unsuitable']==counts['offered']
            assert counts['autoExact']+counts['helpful']<=counts['gaps']
            result[task]=dict(proof=fingerprint(proof),counts=dict(counts),hints=fingerprint(offers))
            print(task,dict(counts),flush=True)
    assert source['scripts']==runtime(a.model)
    return dict(code=digest(Path(__file__)),lock=digest(a.work/LOCK),engine=source,panels=result)


def main():
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('work','parent','root','sayit','model'):
        p.add_argument(name,type=Path)
    p.add_argument('task',choices=('lock','1.8','4B','1.9','previous','regression','report','suggestions'))
    a=p.parse_args()
    w=a.work
    engine(w,a.model)
    inventory_key=inventory(w,a.parent)
    if a.task=='lock':
        once(path(w),inventory_key)
        print(digest(path(w)),inventory_key['n'],inventory_key['content'])
        return
    assert load(path(w))==inventory_key
    seal=checked(w,a.model)
    if a.task=='suggestions':
        once(w/'desktop-hints.json',offer_scores(a,seal))
        return
    if a.task=='report':
        once(w/'desktop-written.json',report(a,seal))
        return
    tasks=batches(w)
    historical=a.task=='regression'
    if a.task=='previous':
        a.version=D['base']
        a.model=w/'e1744'
        a.task='1.9'
    else:
        a.version=VERSION
        if historical:a.task='1.9'
    for folder,context,panels in (tasks[1:] if historical else tasks[:1]):
        a.work=folder
        a.panels=panels
        with context():
            core.run(a)


if __name__=='__main__':
    main()
