"""Fresh plain-text requests on exactly paired inputs, separate from WAV timings."""
from pathlib import Path
import argparse
import sys
import os
import threading
import math
import statistics
import hashlib
from time import perf_counter
from collections import Counter
from contextlib import closing
from types import SimpleNamespace as Object

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from protocol import VERSION,checked,LOCK
from trialgate19 import once
from field19 import load,digest,fingerprint

BANDS=('gap','intact','revision','preserve','semantic','contrast')
STEPS=20


def test_scope(local):
    import numpy as np
    class Provider:
        device='cpu'
        failures=0
        engine=object()
        n=0
        def run(self,ids):
            self.n+=1
            return [ids.copy().astype('f'),ids.copy()+13]

    p=Provider()
    ids=np.array([[2,15,17,3]],dtype=np.int64)
    x=local.TextFrame()
    a,b=x(p,ids)
    a.fill(0)
    b.fill(0)
    m,n=x(p,ids.copy())
    assert p.n==1 and np.array_equal(m,ids) and np.array_equal(n,ids+13)
    x(p,ids.reshape(2,2))
    x(p,ids+1)
    assert p.n==3
    p.failures=1
    x(p,ids)
    assert p.n==4
    p.failures=0
    p.engine=object()
    x(p,ids)
    assert p.n==5
    big=np.repeat(ids,34,axis=1)
    y=local.TextFrame()
    y(p,big)
    assert not y.entries and p.n==6
    for j in range(20):y(p,ids+j)
    assert len(y.entries)==12

    state=threading.local()
    prior=os.environ.pop('MORAI_POLISH_SHARE_TEXT',None)
    probes=[]
    class Editor:
        args=Object(wav=None)
        editor=Object(semantic=Object(local=state))
        @local.text_request
        def check(self,payload,progress=None):
            scope=getattr(state,'text_frame',None)
            if payload=='outer':
                probes.append(scope)
                assert scope is not None
                scope(p,ids)
                assert self.check('nested') is not scope
                assert self.check(dict(wav='empty')) is None
                assert scope is state.text_frame
                raise ValueError('stop')
            return scope

    try:
        e=Editor()
        try:e.check('outer')
        except ValueError as err:assert str(err)=='stop'
        else:raise AssertionError('Missing error')
        assert getattr(state,'text_frame',None) is None and not probes[0].entries
        for key in ('wav','wave','_localAudio','operation'):
            assert e.check({key:1}) is None
        one=e.check(dict(wave=None,operation=None))
        assert one is not None and one is not e.check('again')
        os.environ['MORAI_POLISH_SHARE_TEXT']='0'
        assert e.check('test') is None
    finally:
        if prior is None:os.environ.pop('MORAI_POLISH_SHARE_TEXT',None)
        else:os.environ['MORAI_POLISH_SHARE_TEXT']=prior


def ordered(a,seal):
    from newtext import panel,NEW
    from compare_written19 import outputs
    args=Object(version=VERSION,work=a.work/'tuned19',parent=a.parent)
    selected=[]
    info=load(a.work/'proof1293.json')['inputs']
    for i,name in enumerate(NEW):
        with panel():
            rows,proof=outputs(args,name)
        assert proof['content']==seal['extraWritten' if i else 'written']
        assert proof['1.9']['info']['scripts']==seal['files']
        assert proof['1.8']['info']['checkpoint']==info['previous']
        assert proof['4B']['info']==info['worker']
        key=lambda r:hashlib.sha256(('request19|'+name+'|'+r['input']).encode()).hexdigest()
        for band in BANDS:
            batch=sorted((r for r in rows if r['group'].startswith(band)),key=key)
            assert len(batch)>=STEPS,(name,band)
            selected.extend((key(r),band,r)for r in batch[:STEPS])
    assert len(set(r[0]for r in selected))==len(selected)
    selected.sort(key=lambda row:row[0])
    return [(band,r)for _,band,r in selected]


def stats(rows):
    assert rows and all(0<t<120000 for t in rows)
    return dict(n=len(rows),medianMs=round(statistics.median(rows),3),
                p95Ms=round(sorted(rows)[math.ceil(len(rows)*.95)-1],3),
                meanMs=round(statistics.mean(rows),3),totalMs=round(sum(rows),3))


def summary(samples):
    return {name:stats(data)for name,data in sorted(samples.items())}


def timed(fn,*args):
    start=perf_counter()
    reply=fn(*args)
    return reply,(perf_counter()-start)*1000


def paired(session,items,field):
    times={}
    checks=[]
    settings=('1','0')if field=='1.9' else ('1',)
    for i,(kind,row) in enumerate([items[0],*items]):
        cmd='explicit'if kind=='revision' else 'faithful'
        key=field+('-preview' if cmd=='explicit' else '')
        reference=row['output'][key]
        # Primary request matches its actual task. Explicit mode is evaluated
        # only on revision prompts. The 4B worker has a single stock mode.
        seen=None
        for switch in settings[::1 if i%2 else -1]:
            os.environ['MORAI_POLISH_SHARE_TEXT']=switch
            name='on' if switch=='1'else 'off'
            result,ms=timed(session,row['input'],cmd)
            if isinstance(result,str):result=dict(text=result)
            result.pop('ms',None)
            assert result['text']==reference and not result.get('fallback'),(field,i,kind,cmd)
            if seen is not None:
                assert seen==result,(field,i,'Metadata changed')
            seen=result
            if i:
                times.setdefault(name,[]).append(ms)
                times.setdefault(name+'-'+kind,[]).append(ms)
        if i:checks.append(reference)
        if i and i%60==0:print(field,i,flush=True)
    return summary(times),fingerprint(checks)


def current(a,items):
    sys.path[:0]=[str(a.model),str(a.model/'model')]
    import local
    assert Path(local.__file__).resolve()==a.model.resolve()/'local.py'
    test_scope(local)
    args=Object(preview=True,model=a.model,runtime=a.runtime,backend='cuda',threads=4,sayit=a.sayit,asr_bin=None,
                wav=None,draft=None,mode='faithful',loss=None,full=False,terms=(),context='')
    with closing(local.Session(args))as session:
        session.start()
        assert session.device=='cuda'
        def call(x,cmd):
            return session.request(dict(draft=x,mode=cmd))
        result=paired(call,items,'1.9')
        assert session.recognizer is None
    return result


def parent(a,items):
    import baseline19
    editor,_,ship=baseline19.load18(a.parent)
    def call(x,cmd):
        out,trace=ship.revise(editor,x)if cmd=='explicit'else editor.analyze(x)
        assert not any(v for k,v in trace.items() if 'fallback'in k.lower())
        return out
    return paired(call,items,'1.8')


def control(a,items):
    sys.path.insert(0,str(HERE.parent))
    import compare
    from corpus18 import exclusive
    info=load(a.work/'proof1293.json')['inputs']['worker']
    assert info['adapter']==digest(Path(compare.__file__))
    assert info['weights']==compare.PACKS['4B'][1] and info['worker']==compare.WORKER
    previous=compare.benchmark
    output={}
    checked_rows=[]
    def live(edit,drafts,count):
        assert drafts is None and count==1
        for i,(kind,row)in enumerate([items[0],*items]):
            got,ms=timed(edit,row['input'])
            assert got==row['output']['4B'],('4B',i,kind)
            if i:
                checked_rows.append(got)
                output.setdefault('on',[]).append(ms)
                output.setdefault('on-'+kind,[]).append(ms)
            if i and i%60==0:print('4B',i,flush=True)
        return {}
    try:
        compare.benchmark=live
        opts=argparse.Namespace(bin=a.bin,sayit=a.sayit,score_empty=True,repeat=1)
        with exclusive(a.work):
            _,record=compare.sayit(opts,'4B',None,target_lang='中文')
        assert record['gpu'] and record['bytes']==info['bytes']
        assert len(checked_rows)==len(items)
    finally:
        compare.benchmark=previous
    return summary(output),fingerprint(checked_rows)


def run(a):
    if not __debug__:raise RuntimeError('Assertions required')
    if a.stage=='check':
        sys.path[:0]=[str(a.model),str(a.model/'model')]
        import local
        test_scope(local)
        print('Text request isolation, mutation and recovery checks passed.')
        return
    lock=checked(a.work,a.model)
    cases=ordered(a,lock)
    use={'1.9':current,'1.8':parent,'4B':control}
    scores,proof=use[a.stage](a,cases)
    assert scores['on']['n']==len(cases)==len(BANDS)*STEPS*2
    result=dict(lock=digest(a.work/LOCK),code=digest(Path(__file__)),edition=a.stage,runtime=lock['files'],
                sequence=fingerprint([(name,row['input'])for name,row in cases]),verified=True,
                results=proof,scores=scores,groups=dict(Counter(k for k,_ in cases)))
    once(a.work/('tuned-response-'+a.stage+'.json'),result)
    print(a.stage,scores['on'],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('work','model','parent','runtime','sayit','bin'):
        p.add_argument(k,type=Path)
    p.add_argument('stage',choices=['1.9','1.8','4B','check'])
    run(p.parse_args())
