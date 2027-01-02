"""Replay actual WAV and draft pairs through the desktop backend, including its match gate."""
from collections import Counter
from types import SimpleNamespace
from pathlib import Path
from time import perf_counter
import tempfile,sys,wave
from voice18 import sha,read,write
from dropout18 import records
from score17 import measure,timing


def run(work,root,old,binary,models):
    sys.path[:0]=[str(root),str(root/'model')]
    from local import Session,RequestError
    args=SimpleNamespace(work=work,old=old,cache=work/'audio18',model=root,runtime=None,
                         sayit=models,asr_bin=binary,threads=4,backend='cuda',mode='faithful',
                         draft='',context='',terms=(),wav=None,loss=None,full=False)
    engine=Session(args)
    result=dict(script=sha(root/'local.py'),audio=sha(root/'audio18.json'))
    try:
        engine.start()
        engine.asr()
        with tempfile.TemporaryDirectory(dir=work) as temp:
            path=Path(temp)/'pair.wav'
            for split in ('fresh','legacy'):
                args.split=split
                source,data=records(args)
                reference=read(args.cache/f'{split}-release.json')['rows']
                trace=Counter()
                rows=[]
                times=[]
                for i,((_,row,pcm),event,ref) in enumerate(zip(source,data['events'],reference,strict=True)):
                    with wave.open(str(path),'wb') as f:
                        f.setparams((1,2,16000,0,'NONE','NONE'))
                        f.writeframes(pcm)
                    x=event['truncated']['text']
                    assert x.strip()
                    start=perf_counter()
                    try:
                        reply=engine.request(dict(wave=str(path),loss=event['truncated']['condition'],draft=x))
                        out=reply['text']
                        trace.update({k:reply[k] for k in ('review','accepted','manual')})
                    except RequestError as exc:
                        if exc.code not in ('mismatch','interval'):
                            raise
                        trace[exc.code]+=1
                        out=x
                    times.append(1000*(perf_counter()-start))
                    trace['differences']+=int(out!=ref['1.8+marked']['text'])
                    rows.append(dict(input=x,expected=row['expected'],ms={},output={'manual':out}))
                    if i%32==31:
                        print(split,i+1,trace,flush=True)
                result[split]=dict(summary=measure(rows,'manual'),trace=trace,**timing(times))
                print(result[split])
    finally:
        engine.close()
    write(root/'manual18.json',result)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    run(*map(Path,sys.argv[1:]))

