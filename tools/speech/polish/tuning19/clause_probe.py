"""Post-hoc context diagnostic on the same two authored, frozen panels.

Use the existing deterministic split rule. Run both the last clause alone
and that identical clause plus read-only context. No new training or selection
is performed. The reference is used only to split and score, never as context.
"""
import argparse
from collections import Counter
from pathlib import Path
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from protocol import LOCK, VERSION, checked
from field19 import digest, fingerprint, load, letters
from trialgate19 import once
import followtest19
import newtext


def cases(work,seal):
    rows=[]
    for i,name in enumerate(newtext.NEW):
        with newtext.panel():
            base=newtext.core.authored(name)
        note=newtext.path(work,name)
        assert digest(note)==seal['extraInputs' if i else 'textInputs']
        assert fingerprint(base)==load(note)['content']==seal['extraWritten' if i else 'written']
        for index,item in enumerate(base):
            part=followtest19.split(item)
            if part is None:continue
            group,prior,x,y=part
            assert prior+x==item['input'] and prior+y==item['expected'] and 0<len(prior)<=160
            rows.append((name,index,group,prior,x,y))
    return rows


def metrics(rows,results):
    out={kind:Counter(n=0,solo=0,context=0,gained=0,lost=0,wrong=0)
         for kind in ('safe','semantic','gap')}
    for (_,_,kind,_,x,y),(solo,context) in zip(rows,results,strict=True):
        correct=letters(y)
        a=letters(solo)==correct
        b=letters(context)==correct
        out[kind].update(n=1,solo=int(a),context=int(b),gained=int(b and not a),
                         lost=int(a and not b),wrong=int(not b and letters(context)!=letters(x)))
    for t in out.values():
        assert t['context']==t['solo']+t['gained']-t['lost']
    return out


def run(a):
    seal=checked(a.work,a.model)
    rows=cases(a.work,seal)
    editor,_,engine=newtext.core.load_editor(a)
    folder=VERSION if a.task=='1.9' else 'previous'
    for name in newtext.NEW:
        old=load(a.work/'tuned19'/'written'/folder/(name+'-'+a.task+'.json'))
        assert old['info']==engine and old['outputs']==fingerprint(old['results'])
    results=[]
    print('start',a.task,len(rows),fingerprint(rows),flush=True)
    for _,_,_,prior,x,_ in rows:
        pair=[]
        for ctx in ('',prior):
            text,flags=editor.analyze(x,context=ctx)
            assert isinstance(text,str) and not any(v for k,v in flags.items() if 'fallback' in k.lower())
            pair.append(text)
        results.append(pair)
        if len(results)%100==0:print(a.task,len(results),flush=True)
    from bench19 import runtime
    assert engine['scripts']==runtime(a.model if a.task=='1.9' else a.parent)
    groups=metrics(rows,results)
    once(a.work/('tuned-clause-'+a.task+'.json'),
         dict(lock=digest(a.work/LOCK),script=digest(Path(__file__)),rule=digest(Path(followtest19.__file__)),
              version=VERSION,engine=engine,rows=fingerprint(rows),results=fingerprint(results),
              groups=groups,n=len(rows),postHoc=True))
    print(a.task,groups,flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('work','parent','model'):p.add_argument(name,type=Path)
    p.add_argument('task',choices=['1.9','1.8'])
    run(p.parse_args())
