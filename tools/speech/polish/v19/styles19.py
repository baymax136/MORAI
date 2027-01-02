"""Evaluate the optional modes independently. None is selected by a label.

The default path receives unprompted ASR, and these secondary modes start
from the actual verified transcript, including its speaker eligibility.
The disfluency test starts from the same *unverified* draft on every side.
Only aggregate secondary scores can leave WORK.
"""
from pathlib import Path
import argparse
from collections import Counter
from field19 import digest,load,fingerprint
from bench19 import start,runtime
from trialgate19 import parser,guard,paired,once,PANELS
import flowtrial19

FILE=Path(__file__).resolve()


def fresh(e,a,rows,info):
    from audio19 import allow_revision
    from fluent19 import readable
    results=[]
    tags=Counter()
    for r in rows:
        x=r['output']['auto']
        y,meta=readable(e,x,audit=r['audit'])
        assert not any(v for k,v in meta.items() if 'fallback'in k.lower())
        if not allow_revision(r['audit'],meta):
            y,meta=x,dict(keepSpeaker=1)
        results.append(y)
        for k,v in meta.items():
            if v and isinstance(v,(bool,int)):tags[k]+=int(v)
    assert info['predictions']['auto']==fingerprint([r['output']['auto']for r in rows])
    return dict(audio=info['audio'],prompt=info['inputs'],source=info['predictions']['auto'],
                script=digest(FILE),checkpoint=e.config['checkpoint'],model=runtime(a.model),
                outputs=fingerprint(results),items=results),dict(tags)


def check_flow(a,e,lock,proof):
    from fluent19 import readable
    from polish19 import revise
    path=a.work/'flowtrial-third'
    chosen,meta=flowtrial19.select(a.work,'third')
    assert load(path/'plan.json')==dict(rows=chosen,proof=meta)
    truth,stamp=flowtrial19.labels(chosen,meta,load(path/'notes.json'))
    assert load(path/'manual.json')==dict(answers=truth,record=stamp)
    assert a.notes and digest(path/'manual.json')==a.notes
    by={}
    for k in flowtrial19.SIDES['third']:
        by[k]=paired(a,k,lock,proof)[0]
    outputs={k:[]for k in ('Qwen','1.8','4B','explicit','readable')}
    for tag,j,_,group,x in chosen:
        z=by[tag][j]
        assert z['input']==x
        for k in ('Qwen','1.8','4B'):outputs[k].append(z['output'][k])
        for k,fn in [('explicit',revise),('readable',readable)]:
            y,m=fn(e,x)
            assert not any(v for k,v in m.items() if 'fallback'in k.lower())
            outputs[k].append(y)
    once(path/(a.version+'.json'),dict(outputs=outputs,notes=a.notes))
    out=dict(lock=digest(a.lock),code=digest(FILE),notes=a.notes,labels=stamp,
             scores=flowtrial19.score(chosen,truth,outputs),
             predictions={k:fingerprint(x)for k,x in outputs.items()})
    print('flow',[(k,v['positive']['exact'],v['positive']['improved'],v['positive']['further'],
                  v['preserve']['exact'])for k,v in out['scores'].items()],flush=True)
    return out


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.155)
    lock,proof=guard(a)
    assert runtime(a.model)==lock['files']
    editor,audio=start(a.model)
    assert editor.config['checkpoint']==lock['model']
    if a.task=='flow':
        out=check_flow(a,editor,lock,proof)
    else:
        out=dict(lock=digest(a.lock),code=digest(FILE),panels={})
        for k in a.panels or PANELS:
            rows,info=paired(a,k,lock,proof)
            packet,tags=fresh(editor,a,rows,info)
            once(a.work/'oral'/(a.version+'-readable')/(k+'.json'),packet)
            changed=sum(v!=r['output']['auto'] for v,r in zip(packet['items'],rows,strict=True))
            out['panels'][k]=dict(n=len(rows),changed=changed,outputs=packet['outputs'],tags=tags)
            print('style',k,len(rows),changed,packet['outputs'],flush=True)
    assert runtime(a.model)==lock['files']
    if a.output:once(a.output,out)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    parser(p)
    p.add_argument('model',type=Path)
    p.add_argument('task',choices=['readable','flow'])
    p.add_argument('panels',nargs='*')
    p.add_argument('--notes')
    run(p.parse_args())
