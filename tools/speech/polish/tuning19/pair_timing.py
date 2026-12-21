"""Pair the 1.8 and stock 4B controls with the real desktop WAV requests.

Keep the two processes alive together for the 4B combination. The same
pinned adapter supplies the prompt, calling convention and token limit.
Count every timed request including I/O, ASR and any actual cap fallback.
"""
from pathlib import Path
from time import perf_counter
import argparse
import sys
import tempfile

HERE=Path(__file__).resolve().parent
sys.path.extend((str(HERE),str(HERE.parent/'release19')))
from protocol import checked, LOCK
from lock_trial import NAMES
from field19 import load, raw, digest, fingerprint
from record19 import load_run
from trialgate19 import once
from corpus18 import exclusive
import speed19
import speed_release as desktop


def run(a):
    if not __debug__:raise RuntimeError('Enable assertions')
    if a.last:
        from protocol import locked, GROUPS, TRIAL
        stamp=TRIAL
        locked(a.work,a.model)
        panels=GROUPS
    else:
        stamp=LOCK
        checked(a.work,a.model)
        if a.rooms:
            import check_trial
            panels=check_trial.GROUPS
        else:
            panels=NAMES if a.fresh else tuple(speed19.SETS)+tuple(desktop.NAMES)
    rows=desktop.cohort(a.work,a.size,panels)
    assert len(rows)==a.size*len(panels)
    w=a.work
    truth={}
    first={}
    predicted={}
    limit=set()
    source=[]
    proof=load(w/'proof1293.json')['inputs']
    for p in panels:
        packet=load_run(w,p,'whole')
        control=load(w/'baseline'/(p+'-'+a.engine+'.json'))
        assert control['key']['audio']==packet['source']
        assert control['key']['version']==a.engine
        assert control['key']['inputs']==fingerprint([z['heard'][0]for z in packet['rows']])
        assert control['key']['observations']==fingerprint([z['heard']for z in packet['rows']])
        assert control['outputs']==fingerprint([z['text']for z in control['results']])
        if a.engine=='4B':assert control['model']==proof['worker']
        else:assert control['model']['checkpoint']==proof['previous']
        for i,(clip,record) in enumerate(zip(packet['rows'],control['results'],strict=True)):
            truth[p,i]=clip['key']
            first[p,i]=clip['heard'][0]
            predicted[p,i]=record['text']
            if record.get('capped'):
                limit.add((p,i))
                assert record['text']==first[p,i]
        source.append(control['outputs'])
    start=perf_counter()
    e,audio=speed19.engine(a)
    setup=dict(editorMs=round(1000.*(perf_counter()-start),2))
    start=perf_counter()
    frames=[]
    order=[]
    drafts=[]
    outputs=[]
    with tempfile.TemporaryDirectory(dir=w,prefix='wall-')as tmp, \
            audio.Recognizer(a.sayit/'runtime-2.2.1',a.sayit)as rec:
        setup['recognizerMs']=round(1000.*(perf_counter()-start),2)
        assert 'Vulkan' in rec.backend
        backend=rec.backend
        wave=Path(tmp)/'turn.wav'

        def measure(edit):
            for count,(p,i,item)in enumerate([rows[0],*rows]):
                pcm=raw(w,item)
                desktop.write_wave(wave,pcm)
                assert item['sha256']==truth[p,i]
                begin=perf_counter()
                split=None
                capped=False
                if edit is None:
                    x,y,meta=audio.transcribe(e,wave,rec)
                else:
                    x=rec.decode(audio.read_pcm(wave))
                    split=perf_counter()
                    try:
                        y=edit(x) if x.strip() else ''
                    except ValueError as err:
                        if str(err)!='Truncated or empty response' or (p,i)not in limit:raise
                        capped=True
                        y=x
                    meta=dict(segments=1)
                end=perf_counter()
                assert capped==((p,i)in limit)
                assert meta['segments']==1 and x==first[p,i] and y==predicted[p,i],(p,i)
                assert not any(v and ('fallback' in k.lower()or k=='incompleteCheck')
                               for k,v in meta.items()),(p,i)
                point=dict(set=p,position=i,sec=round(len(pcm)/32000.,5),
                           final=round((end-begin)*1000.,3),capped=capped)
                if split:
                    point.update(asr=round((split-begin)*1000.,3),processor=round((end-split)*1000.,3))
                if not count:
                    setup['firstTurnMs']=point['final']
                    continue
                frames.append(point)
                order.append(item['sha256'])
                drafts.append(x)
                outputs.append(y)
                if count%20==0:print(a.engine,count,'/',len(rows),flush=True)
        if e is None:
            sys.path.insert(0,str(HERE.parent))
            import compare
            worker=proof['worker']
            assert worker['adapter']==digest(Path(compare.__file__))
            assert worker['weights']==compare.PACKS['4B'][1] and worker['worker']==compare.WORKER
            old=compare.benchmark
            def live(edit,drafts,count):
                assert drafts is None and count==1
                measure(edit)
                return {}
            try:
                compare.benchmark=live
                opts=argparse.Namespace(bin=a.root,sayit=a.sayit,score_empty=True,repeat=1)
                with exclusive(w):
                    _,record=compare.sayit(opts,'4B',None,target_lang='中文')
                assert record['gpu'] and record['bytes']==worker['bytes']
                setup.update(worker=record,identity=worker)
            finally:
                compare.benchmark=old
        else:
            assert e.config['checkpoint']==proof['previous']
            setup['checkpoint']=e.config['checkpoint']
            # The original timing script validated 1.8 without measuring it.
            # Require every turn to pass its identity check, as in the 4B arm.
            measure(None)
    assert len(frames)==len(rows)
    duration=sum(z['sec']for z in frames)
    stats={k:desktop.stats([z[k]for z in frames])for k in ('final','asr','processor')if k in frames[0]}
    value=dict(n=len(rows),source=fingerprint(order),panels=list(panels),inputs=fingerprint(drafts),
               results=fingerprint(outputs),sameDraft=True,sameTranscript=True,
               script=digest(Path(__file__)),lock=digest(w/stamp),baseline=fingerprint(source),
               asr=backend,engine=a.engine,method='WAV to warm local result in one timed call',
               audioSeconds=round(duration,3),startup=setup,summary=stats,points=frames,
               realTimeFactor=round(sum(z['final']for z in frames)/duration/1000.,5),
               capped=sum(z['capped']for z in frames))
    import json
    once(a.output,json.loads(json.dumps(value,allow_nan=False)))
    print(a.engine,stats['final'],flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('work','parent','root','sayit','model','output'):
        p.add_argument(name,type=Path)
    p.add_argument('engine',choices=('4B','1.8'))
    p.add_argument('--size',type=int,default=24,choices=range(1,61))
    p.add_argument('--rooms',action='store_true')
    p.add_argument('--fresh',action='store_true')
    p.add_argument('--last',action='store_true')
    run(p.parse_args())
