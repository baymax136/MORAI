"""Summarize the two frozen new panels without requiring prior development suites.

This uses the original tables, model identities and inputs. The optional
reference suggestions are evaluated separately from automatic restoration.
"""
from pathlib import Path
from collections import Counter
from types import SimpleNamespace as Options
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from protocol import checked,VERSION,D,LOCK
from field19 import load,digest,fingerprint
from trialgate19 import once
from compare_written19 import outputs,tables
import newtext


def batches(a,seal):
    for j,name in enumerate(newtext.NEW):
        stamp=newtext.path(a.work,name)
        proof=load(stamp)
        assert proof==newtext.inventory(a.work,a.parent,name)
        assert proof['content']==seal['extraWritten' if j else 'written']
        assert digest(stamp)==seal['extraInputs' if j else 'textInputs']
        yield name,proof


def summary(a,seal):
    groups={}
    control=load(a.work/'proof1293.json')['inputs']
    for name,ref in batches(a,seal):
        reports={}
        for identity in [load(a.work/'final-lock.json'),seal]:
            run=Options(parent=a.parent,work=a.work/'tuned19',version=identity['version'])
            with newtext.panel():
                rows,proof=outputs(run,name)
            assert proof['1.9']['info']['scripts']==identity['files']
            assert proof['1.9']['info']['checkpoint']==identity['model']
            assert proof['4B']['info']==control['worker']
            assert proof['1.8']['info']['checkpoint']==control['previous']
            assert proof['content']==ref['content'] and proof['inputs']==ref['inputs']
            reports[run.version]=dict(proof=proof,metrics=tables(rows))
        for k in ('content','inputs','1.8','4B'):
            assert reports[D['base']]['proof'][k]==reports[VERSION]['proof'][k]
        groups[name]=dict(heldOut=name==newtext.NAME,additional=name==newtext.EXTRA,runs=reports)
        print(name,len(rows),flush=True)
    return dict(panels=groups)


def hints(a,seal):
    from bench19 import runtime
    a.task='1.9'
    editor,_,source=newtext.core.load_editor(a)
    from termreview19 import inspect
    assert runtime(a.model)==source['scripts']==seal['files']
    assert source['checkpoint']==seal['model']
    groups={}
    for name,ref in batches(a,seal):
        with newtext.panel():
            rows=newtext.core.authored(name)
        p=a.work/'tuned19'/'written'/VERSION/(name+'-1.9.json')
        recorded=load(p)
        assert recorded['info']==source and recorded['data']==ref['content']==fingerprint(rows)
        assert recorded['outputs']==fingerprint(recorded['results'])
        counts=Counter(offered=0,helpful=0,unsuitable=0)
        offers=[]
        for j,(item,output) in enumerate(zip(rows,recorded['results'],strict=True)):
            x,y,exact=item['input'],output['text'],item['expected']
            gap=item['group'].startswith('gap')
            counts.update(n=1,gaps=int(gap),autoExact=int(gap and y==exact))
            if y!=x:continue
            hint=inspect(editor,x,'',())
            if not hint:continue
            i,b=hint['location'],hint['donor']
            s,t=hint['shorter'],hint['longer']
            assert not hint['prior'] and 0<=i<=len(x)-len(s) and 0<=b<=len(x)-len(t)
            assert x[i:i+len(s)]==s and x[b:b+len(t)]==t
            z=x[:i]+t+x[i+len(s):]
            counts.update(offered=1,helpful=int(gap and z==exact),unchangedInput=int(x==exact),
                          unsuitable=int(not gap or z!=exact))
            offers.append([j,hint])
        assert counts['helpful']+counts['unsuitable']==counts['offered']
        assert counts['autoExact']+counts['helpful']<=counts['gaps']
        groups[name]=dict(data=recorded['data'],outputs=recorded['outputs'],
                          counts=dict(counts),hints=fingerprint(offers))
        print(name,dict(counts),flush=True)
    assert runtime(a.model)==source['scripts']
    return dict(engine=source,panels=groups)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('work','parent','model'):
        p.add_argument(k,type=Path)
    p.add_argument('mode',choices=['written','hints'])
    a=p.parse_args()
    seal=checked(a.work,a.model)
    result=(summary if a.mode=='written' else hints)(a,seal)
    once(a.work/('tuned-core-'+a.mode+'.json'),
         dict(result,lock=digest(a.work/LOCK),script=digest(Path(__file__)),files=seal['files']))

