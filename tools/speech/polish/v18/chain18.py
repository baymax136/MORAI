"""Timing from an actual WAV open to the faithful result. One reusable scratch WAV."""
from pathlib import Path
from time import perf_counter
from collections import Counter
from contextlib import contextmanager
import tempfile,wave,sys
from voice18 import sha,read,write
from score17 import timing


def run(work,root,binary,models):
    sys.path[:0]=[str(root),str(root/'model')]
    from delivery18 import Editor
    import audio18
    inputs=read(work/'drafts18.json')
    source=read(work/'voice-new.json')['rows']
    prior=read(root/'voice18.json')
    assert len(inputs)==len(source)==1100
    subset=[(r,result) for r,result in zip(inputs,source) if r['fresh']]
    assert len(subset)==156
    editor=Editor(root/'model',threads=4,backend='cuda')
    editor.warm()
    editor.semantic.load()
    assert editor.semantic.provider.device=='cuda'
    assert editor.config['checkpoint']==prior['runs']['new']['model']['checkpoint']
    elapsed=[]
    states=Counter()
    seconds=0.
    start=perf_counter()
    with tempfile.TemporaryDirectory(dir=work) as temp,audio18.Recognizer(binary,models) as recognizer:
        setup=perf_counter()-start
        path=Path(temp)/'input.wav'
        for i,(row,reference) in enumerate(subset[:1]+subset):
            file=work/row['panel']/(row['code']+'.pcm')
            assert sha(file)==row['sha256']
            pcm=file.read_bytes()
            with wave.open(str(path),'wb') as f:
                f.setparams((1,2,16000,0,'NONE','NONE'))
                f.writeframes(pcm)
            begin=perf_counter()
            x,y,trace=audio18.transcribe(editor,path,recognizer)
            duration=perf_counter()-begin
            if i==0:
                continue
            seconds+=len(pcm)/32000.
            elapsed.append(duration*1000.)
            states.update(draftDifferences=int(x!=row['input']),resultDifferences=int(y!=reference['result']),
                          review=trace.get('review',0),accepted=trace.get('accepted',0),
                          segments=trace['segments'])
            if i%30==0:
                print(i,states,flush=True)
        summary=dict(timing(elapsed),**states,asrStartupMs=round(1000*setup,2),audioSeconds=round(seconds,3),
                     processSeconds=round(sum(elapsed)/1000,3),realTimeFactor=round(sum(elapsed)/1000/seconds,4),
                     backend=recognizer.backend,editor=editor.semantic.provider.name,
                     audio=sha(root/'audio18.py'),voice=sha(root/'voice18.json'))
    print(summary)
    write(root/'chain18.json',summary)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    run(*map(Path,sys.argv[1:]))

