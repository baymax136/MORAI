"""Warm WAV replay through the actual local preview session, with read-only first drafts.

Each item is read from a newly written WAV. The worker is kept warm but may
not consult stored transcripts. A count of secondary calls is diagnostic
only. In strict mode, require the entire batch-level benchmark to agree
with every real-time request. No example text is written to the results.
"""
from pathlib import Path
from collections import defaultdict
from time import perf_counter
from types import SimpleNamespace
import argparse
import math
import sys
import tempfile
import wave

HERE=Path(__file__).resolve().parent
sys.path.extend((str(HERE),str(HERE.parent/'assess19'),str(HERE.parent/'advance19')))
from seal_release import NAMES
import speed19
from field19 import digest,save,load,fingerprint,raw
from bench19 import runtime


def stats(durations):
    values=sorted(durations)
    return dict(speed19.summary(values),p99Ms=round(values[math.ceil(len(values)*.99)-1],2),n=len(values))


def identities(root):
    return dict(files=runtime(root),local=digest(root/'local.py'),window=digest(root/'Preview.cs'))


def cohort(work,n,panels):
    prior=speed19.SETS
    try:
        speed19.SETS=tuple(panels)
        return speed19.samples(work,n)
    finally:
        speed19.SETS=prior


def options(a):
    return SimpleNamespace(model=a.model,runtime=a.runtime,sayit=a.sayit,asr_bin=None,
        preview=True,mode='faithful',draft='',context='',wav=None,terms=(),loss=None,
        full=False,backend='cuda',threads=4)


def forecast(work,panels,version,engine):
    prev={}
    if version:
        for tag in panels:
            doc=load(work/'experiments'/version/(tag+'.json'))
            assert doc['outputs']==fingerprint(doc['results']) and doc['key']['files']==engine['files']
            prev[tag]=[r['auto'] for r in doc['results']]
    return prev


def write_wave(path,data):
    with wave.open(str(path),'wb')as f:
        f.setparams((1,2,16000,0,'NONE','NONE'))
        f.writeframes(data)


def instrument(editor,records):
    """Diagnostic run only. Group nested spans without capturing user content."""
    from functools import wraps
    import audio19,pipeline19,clockgate19
    def select(obj,key):
        original=getattr(obj,key)
        @wraps(original)
        def call(*args,**kwargs):
            start=perf_counter()
            try:
                return original(*args,**kwargs)
            finally:
                records[key].append(round(1000*(perf_counter()-start),3))
        setattr(obj,key,call)
    for name in ('analyze','shifted','acoustic','_listen','missing','separate','fragment','attribution','margin'):
        select(editor,name)
    for obj,name in ((pipeline19,'prepare'),(audio19,'_first'),(audio19,'request'),(clockgate19,'recheck')):
        select(obj,name)


def run(a):
    if not __debug__:raise RuntimeError('Assertions required')
    if a.output.exists():raise FileExistsError(a.output)
    if not 1<=a.size<=60:raise ValueError('sample count per source')
    engine=identities(a.model)
    panels=tuple(speed19.SETS)+tuple(NAMES)
    fresh=('floor19','retake19','exchange19')
    if a.rooms:
        import check_trial
        panels=check_trial.GROUPS
    if a.fresh:panels=fresh
    if a.version:
        from protocol import locked,VERSION
        assert a.version==VERSION
        locked(a.work,a.model)
    if a.last:
        from protocol import GROUPS
        assert a.version
        panels=GROUPS
    records=cohort(a.work,a.size,panels)
    assert len(records)==len(panels)*a.size
    from record19 import load_run
    known={key:load_run(a.work,key,'whole')['rows']for key in panels}
    predicted=forecast(a.work,panels,a.version,engine)
    sys.path[:0]=[str(a.model),str(a.model/'model')]
    start=perf_counter()
    import torch,local
    torch.set_num_threads(3)
    session=local.Session(options(a))
    try:
        session.start()
        startup=dict(editorMs=round(1000*(perf_counter()-start),2))
        assert session.device=='cuda'
        start=perf_counter()
        rec=session.asr()
        startup['recognizerMs']=round(1000*(perf_counter()-start),2)
        assert 'Vulkan'in rec.backend
        calls=[]
        measures=defaultdict(list)
        native=rec._call
        def native_io(raw=None):
            origin=perf_counter()
            response=native(raw)
            calls.append([len(raw),round(1000*(perf_counter()-origin),3)])
            return response
        if a.profile:
            rec._call=native_io
            instrument(session.editor,measures)
        rows=[]
        keys=[]
        xall=[]
        yall=[]
        with tempfile.TemporaryDirectory(dir=a.work,prefix='timing-') as tmp:
            target=Path(tmp)/'local.wav'
            for count,(tag,index,item)in enumerate([records[0],*records]):
                clip=raw(a.work,item)
                write_wave(target,clip)
                calls.clear()
                measures.clear()
                progress=[]
                def emit(packet):
                    if 'interim'in packet:
                        progress.append((1000.*(perf_counter()-before),packet))
                tap=local.FirstDraft(emit)
                before=perf_counter()
                reply=session.request(dict(wave=str(target),firstDraft=True),tap)
                elapsed=1000.*(perf_counter()-before)
                info=reply['stats']
                x,y=reply['draft'],reply['text']
                ref=known[tag][index]
                assert item['sha256']==ref['key'] and x==ref['heard'][0],(tag,index,'draft')
                assert len(progress)==1 and progress[0][1]==dict(progress=1,count=1,interim=x),(tag,index,'event')
                assert not reply['fallback'] and not info.get('incompleteCheck') and info['segments']==1
                assert reply['verified']==y and 'transcribe' not in vars(rec)
                if predicted:assert y==predicted[tag][index],(tag,index,'final')
                initial=progress[0][0]
                assert 0<initial<=elapsed
                if not count:
                    startup.update(firstTurnMs=round(elapsed,2),firstDraftMs=round(initial,2))
                    continue
                keys.append(item['sha256'])
                xall.append(x)
                yall.append(y)
                row=dict(set=tag,position=index,first=round(initial,3),final=round(elapsed,3),
                         sec=round(len(clip)/32000.,5),review=bool(reply['review']),
                         changed=x!=y,accepted=bool(reply['accepted']),manual=bool(reply['manual']))
                if a.profile:
                    row.update(native=calls.copy(),stages=dict(measures),flags={k:v for k,v in info.items() if v})
                rows.append(row)
                if count%20==0:
                    print('done',count,'of',len(records),round(sum(k['final']for k in rows)/1000.,2),flush=True)
        summary={}
        for group,subset in (('all',rows),('review',[r for r in rows if r['review']]),
                    ('ordinary',[r for r in rows if not r['review']]),
                    ('le5',[r for r in rows if r['sec']<=5]),
                    ('5to10',[r for r in rows if 5<r['sec']<=10]),
                    ('gt10',[r for r in rows if r['sec']>10])):
            if subset:summary[group]={k:stats([r[k]for r in subset])for k in ('first','final')}
        assert engine==identities(a.model)
        seconds=sum(r['sec']for r in rows)
        result=dict(engine=engine,profile=bool(a.profile),method='local.Session.request with a read-only first draft',
                    script=digest(Path(__file__)),panels=panels,source=fingerprint(keys),n=len(rows),
                    startup=startup,inputs=fingerprint(xall),results=fingerprint(yall),sameDraft=True,
                    sameTranscript=bool(a.version),asr=rec.backend,gpu=session.editor.semantic.provider.name,
                    torchAllocatedPeak=torch.cuda.max_memory_allocated(),audioSeconds=round(seconds,3),
                    realTimeFactor=round(sum(r['final']for r in rows)/1000./seconds,5),
                    summary=summary,points=rows)
        save(a.output,result)
        print(summary['all'],flush=True)
    finally:
        session.close()


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    for key in ('work','model','runtime','sayit','output'):
        p.add_argument(key,type=Path)
    p.add_argument('--version')
    p.add_argument('--size',type=int,default=24)
    p.add_argument('--profile',action='store_true')
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--rooms',action='store_true')
    mode.add_argument('--fresh',action='store_true')
    mode.add_argument('--last',action='store_true')
    mode.add_argument('--text',action='store_true')
    p.add_argument('--parent',type=Path)
    args=p.parse_args()
    if args.text:
        from protocol import locked,VERSION
        if not __debug__ or args.output.exists() or not args.parent:
            raise ValueError('Enable assertions, specify a new output and supply --parent')
        book=locked(args.work,args.model)
        assert args.version==VERSION and book['files']==runtime(args.model)
        speed19.prose(args)
    else:
        run(args)
