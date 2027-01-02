"""Paired warm latency. Decode actual WAVs in fresh, sequential GPU processes."""
from pathlib import Path
from collections import Counter,defaultdict
from time import perf_counter
import argparse,hashlib,json,math,sys,tempfile,wave
from bench19 import start,runtime
from field19 import data,load,save,raw,digest,fingerprint
from score17 import timing

SETS=('archive','meeting19','net19','read19','switch19','brisk19','pause19','hall19','arraydev','headdev')


def samples(work,n):
    # Stratify by origin only. No filtering on the timing or quality of the output.
    rows=[]
    for name in SETS:
        clips=data(work,name)
        items=sorted(enumerate(clips),key=lambda item:item[1]['sha256'])[:n]
        rows.extend((name,j,r) for j,r in items)
    return sorted(rows,key=lambda item:item[-1]['sha256'])


def summary(ms):
    return dict(timing(ms),meanMs=round(sum(ms)/len(ms),2),maxMs=round(max(ms),2),
                totalSeconds=round(sum(ms)*.001,3))


def guard(editor,revise):
    import bench_text as bt
    import bench_text_score as sc
    tests=bt.written('guard',None)
    cache={}
    groups=defaultdict(lambda:defaultdict(Counter))
    for row in tests:
        x,y=row['input'],row['expected']
        if x not in cache:
            cache[x]=(editor.analyze(x)[0],revise(editor,x)[0])
        for label,z in zip(('faithful','explicit'),cache[x]):
            exact=z==y if row['group']=='literal' else sc.key(z)==sc.key(y)
            for key in ('all',row['group']):
                groups[key][label].update(n=1,preserved=int(sc.LOCK.findall(x)==sc.LOCK.findall(z)),exact=int(exact))
    cases=[(r['group'],r['input'],r['expected']) for r in tests]
    assert len(cases)==736 and len(cache)==700
    return dict(n=len(cases),distinct=len(cache),summary=groups,
                casesSHA256=hashlib.sha256(json.dumps(cases,ensure_ascii=False).encode()).hexdigest())


def prose(args):
    editor,_=start(args.model)
    from polish19 import revise
    from written19 import tests
    samples=tests(args.parent,'blind19')
    expected=load(args.work/'written'/args.version/'blind19-1.9.json')
    assert expected['data']==fingerprint(samples) and expected['outputs']==fingerprint(expected['results'])
    assert expected['info']['checkpoint']==editor.config['checkpoint'] and expected['info']['scripts']==runtime(args.model)
    for row in samples[:6]:
        editor.analyze(row['input'])
        revise(editor,row['input'])
    latency=defaultdict(list)
    for row,ref in zip(samples,expected['results'],strict=True):
        x=row['input']
        for key in ('text','revision'):
            start0=perf_counter()
            y,info=editor.analyze(x) if key=='text' else revise(editor,x)
            took=(perf_counter()-start0)*1000.
            assert not any(v for k,v in info.items() if 'fallback' in k.lower())
            assert y==ref[key]
            latency[key].append(took)
    result=dict(inputs=fingerprint(samples),outputs=expected['outputs'],identity=expected['info'],
                latency={k:summary(ms) for k,ms in latency.items()},guard=guard(editor,revise))
    assert result['guard']['casesSHA256']==load(args.parent/'speed18.json')['guard']['casesSHA256']
    save(args.output,result)
    print(result['latency'],result['guard']['summary']['all'],flush=True)


def engine(args):
    if args.engine=='1.9':
        return start(args.model)
    if args.engine=='1.8':
        from baseline19 import load18
        return load18(args.parent)[:2]
    sys.path[:0]=[str(args.model),str(args.model/'model')]
    import audio19
    return None,audio19


def measure(args):
    records=samples(args.work,args.size)
    begin=perf_counter()
    e,audio=engine(args)
    load_text=(perf_counter()-begin)*1000.
    from record19 import load_run
    known={key:load_run(args.work,key,'whole')['rows'] for key in SETS}
    forecast={}
    for tag in SETS:
        if args.engine=='1.9':
            doc=load(args.work/'experiments'/args.version/(tag+'.json'))
            assert doc['outputs']==fingerprint(doc['results']) and doc['key']['files']==runtime(args.model)
            forecast[tag]=[r['auto'] for r in doc['results']]
        else:
            doc=load(args.work/'baseline'/(tag+'-'+args.engine+'.json'))
            forecast[tag]=[r['text'] for r in doc['results']]
            assert doc['outputs']==fingerprint(forecast[tag])
    asr_start=perf_counter()
    points=[]
    stats=Counter()
    elapsed=[]
    keys=[]
    startup={}
    with tempfile.TemporaryDirectory(prefix='latency-',dir=args.work) as folder, \
            audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as recognizer:
        startup['recognizerMs']=round((perf_counter()-asr_start)*1000.,2)
        device=recognizer.backend
        assert 'Vulkan' in device
        path=Path(folder)/'turn.wav'
        for seq,(tag,index,row) in enumerate([records[0],*records]):
            pcm=raw(args.work,row)
            with wave.open(str(path),'wb') as writer:
                writer.setparams((1,2,16000,0,'NONE','NONE'))
                writer.writeframes(pcm)
            begin=perf_counter()
            if e is not None:
                x,y,meta=audio.transcribe(e,path,recognizer)
            else:
                x=recognizer.decode(audio.read_pcm(path))
                y=None
                meta=dict(segments=1)
            duration=(perf_counter()-begin)*1000.
            ref=known[tag][index]
            assert row['sha256']==ref['key']
            assert x==ref['heard'][0] and meta['segments']==1,(tag,index)
            if y is not None:
                assert y==forecast[tag][index],(tag,index)
            assert not any(v for k,v in meta.items() if 'fallback' in k.lower() or k=='incompleteCheck'),(tag,index)
            if not seq:
                startup.update(editorMs=round(load_text,2),firstTurnMs=round(duration,2))
                continue
            stats.update(review=int(meta.get('review',0)>0),accepted=int(meta.get('accepted',0)>0))
            elapsed.append(duration)
            points.append((tag,index,x,y,len(pcm)/32000.))
            keys.append(row['sha256'])
            if seq%20==0:
                print(seq,round(sum(elapsed)/1000.,2),flush=True)
    asr=summary(elapsed) if e is None else None
    if e is None:
        from baseline19 import say
        outputs,network=say(args,[z[2] for z in points])
        processor=[]
        for i,(record,value) in enumerate(zip(points,outputs,strict=True)):
            name,j=record[:2]
            assert value['text']==forecast[name][j]
            processor.append(float(value['ms']))
            elapsed[i]+=processor[-1]
        method='Sum of separate paired measurements of WAV to Qwen and the local 4B worker'
    else:
        method='End-to-end WAV to verified transcript without reuse of cached recognition'
    seconds=sum(z[-1] for z in points)
    doc=dict(n=len(records),engine=args.engine,backend=device,method=method,startup=startup,source=fingerprint(keys),
             inputs=fingerprint([x for _,_,x,_,_ in points]),results=fingerprint([forecast[k][j] for k,j,*_ in points]),
             audioSeconds=round(seconds,3),wall=summary(elapsed),realTimeFactor=round(sum(elapsed)/1000/seconds,5),
             counts=dict(stats),sameDraft=True,sameTranscript=True,panels=list(SETS),script=digest(Path(__file__)))
    if e is None:
        doc.update(asr=asr,processor=summary(processor),worker=network)
    else:
        import torch
        doc.update(gpu=e.semantic.provider.name,torchAllocatedPeak=torch.cuda.max_memory_allocated(),
                   checkpoint=e.config['checkpoint'])
    print(doc['engine'],doc['wall'],doc['realTimeFactor'],flush=True)
    save(args.output,doc)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    parser=argparse.ArgumentParser()
    for name in ('work','parent','root','sayit','model','output'):
        parser.add_argument(name,type=Path)
    parser.add_argument('engine',choices=('1.8','1.9','4B','text'))
    parser.add_argument('--version',default='final')
    parser.add_argument('--size',type=int,default=24)
    args=parser.parse_args()
    if args.engine=='text':
        prose(args)
    else:
        measure(args)
