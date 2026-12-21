"""One unshared GPU workload at a time. New file read, fresh Qwen result,
actual local editor, audit and response. No cached first pass for timing."""
import sys,os,time,wave,tempfile,statistics,math,argparse,hashlib
from pathlib import Path
from types import SimpleNamespace
from time import perf_counter
from field19 import load,save,fingerprint,digest,raw
from corpus18 import exclusive
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from audio_eval import get,identity

TIMED=('16','09','08','23','07','02','M','19','14','06','13')
def cohort(w,take):
    selected=[]
    for key in TIMED:
        items,first=get(w,key)
        def order(i):return hashlib.sha256(('latency20v1'+key+items[i]['sha256']).encode()).digest()
        available=[i for i,z in enumerate(items) if z['seconds']<=18.95 and first[i]['text'].strip()]
        for i in sorted(available,key=order)[:take]:
            selected.append((key,i,items[i],first[i]))
    assert len(selected)==take*len(TIMED)
    return sorted(selected,key=lambda t:hashlib.sha256(('run20'+t[2]['sha256']).encode()).digest())

def to_wave(dst,pcm):
    with wave.open(str(dst),'wb')as wave_out:
        wave_out.setparams((1,2,16000,0,'NONE','NONE'))
        wave_out.writeframes(pcm)

def stats(values):
    data=sorted(values)
    return {k:round(v,2)for k,v in [('median',statistics.median(data)),('p90',data[math.ceil(.9*len(data))-1]),
        ('p95',data[math.ceil(.95*len(data))-1]),('p99',data[math.ceil(.99*len(data))-1]),
        ('worst',data[-1]),('mean',statistics.mean(data)),('above1000',sum(z>1000 for z in data))]}

def main(w,root,say,rt,tag,take):
    dataset=cohort(w,take)
    sys.path[:0]=[str(root),str(root/'model')]
    import local,audio19
    engine=dict(tag=tag,python=identity(root),recognizer=digest(root/'model'/'language19.py'))
    begin=time.monotonic()
    opts=SimpleNamespace(model=root,runtime=rt,sayit=say,asr_bin=None,preview=True,mode='faithful',
        draft='',context='',wav=None,terms=(),loss=None,full=False,backend='cuda',threads=4)
    session=rec=None;records=[];setup={};expected={}
    for key in TIMED:
        doc=w/'numbers'/(('p20' if tag=='ship' else tag)+'-'+key+'.json')
        if doc.exists():expected[key]=load(doc)['items']
    def measure(edit):
        nonlocal rec
        with tempfile.TemporaryDirectory(dir=w,prefix='timing-') as tmp:
            f=Path(tmp)/'turn.wav'
            for count,(key,i,row,first)in enumerate(dataset[:2]+dataset,-1):
                to_wave(f,raw(w,row))
                events=[]
                def notify(obj):
                    if 'interim' in obj:events.append(((perf_counter()-start)*1000,obj['interim']))
                tap=local.FirstDraft(notify)
                start=perf_counter()
                if edit is None:
                    rep=session.request(dict(wave=str(f),firstDraft=True),tap)
                    end=perf_counter()
                    x,y=rep['draft'],rep['text']
                    info=rep['stats']
                    assert not rep['fallback'] and not info.get('incompleteCheck') and info['segments']==1
                    assert rep['verified']==y and 'transcribe' not in vars(rec)
                    assert len(events)==1 and events[0][1]==x
                    initial=events[0][0]
                else:
                    x=rec.decode(audio19.read_pcm(f));initial=(perf_counter()-start)*1000
                    y=edit(x) if x.strip() else ''
                    end=perf_counter()
                    info={}
                elapsed=(end-start)*1000
                assert 0<initial<=elapsed and first['text']==x,(key,i,'draft')
                verified=None
                if key in expected and i<len(expected[key]):verified=expected[key][i]['text']==y
                event=dict(key=key,index=i,seconds=row['seconds'],draft=round(initial,3),end=round(elapsed,3),
                    extra=round(elapsed-initial,3),review=bool(info.get('review') or info.get('manual')),
                    reads=info.get('recoveryViews'),consistent=verified,content=fingerprint(y))
                if count<=0:
                    setup.setdefault('warmup',[]).append(event)
                    continue
                records.append(event)
                if count%20==0:print(tag,count,round(time.monotonic()-begin,1),flush=True)
    try:
        if tag=='4B':
            import compare
            with audio19.Recognizer(say/'runtime-2.2.1',say) as rec:
                assert 'Vulkan' in rec.backend
                saved=compare.benchmark
                def harness(edit,drafts,count):
                    assert drafts is None and count==1
                    measure(edit)
                    return {}
                compare.benchmark=harness
                try:
                    args=argparse.Namespace(bin=w/'sayit-bin',sayit=say,score_empty=True,repeat=1)
                    with exclusive(w):_,meta=compare.sayit(args,'4B',None,target_lang='中文')
                    assert meta['gpu'];engine['control']=meta
                finally:compare.benchmark=saved
        else:
            import torch
            torch.set_num_threads(3)
            session=local.Session(opts);session.start();rec=session.asr()
            assert session.device=='cuda' and 'Vulkan'in rec.backend
            engine.update(editor=session.editor.edition,backend=rec.backend,gpu=torch.cuda.get_device_name(0))
            measure(None)
    finally:
        if session is not None:session.close()
    assert len(records)==len(dataset)
    summary={k:stats([r[k]for r in records])for k in ['draft','extra','end']}
    summary.update(n=len(records),confirmed=sum(r['consistent']is True for r in records),different=sum(r['consistent']is False for r in records),
                   seconds=round(sum(r['seconds']for r in records),3),review=sum(r['review']for r in records))
    assert all(z['consistent'] is not False for z in records) or tag=='4B'
    entry=dict(summary=summary,engine=engine,setup=setup,
               order=fingerprint([r['sha256']for k,i,r,x in dataset]),inputs=fingerprint([x['text']for k,i,r,x in dataset]),
               hash=fingerprint(records),rows=records)
    save(w/('latency-'+tag+'.json'),entry)
    print(tag,'done',summary['end'],flush=True)

if __name__=='__main__':
    main(*map(Path,sys.argv[1:5]),sys.argv[5],int(sys.argv[6]))
