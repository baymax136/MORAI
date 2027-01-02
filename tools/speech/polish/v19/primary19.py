"""One on-device first draft per training clip. No commercial teacher or field cases."""
from pathlib import Path
import sys,time
from native19 import Recognizer
from audio18 import LIBRARY,WEIGHTS
from field19 import load,data,save,digest,fingerprint,raw

PANELS=('parallel19','conference19')


def key(clips):
    return dict(pcm=fingerprint([z['sha256'] for z in clips]),asr=WEIGHTS,engine=LIBRARY,
                adapter=digest(Path(__file__).with_name('native19.py')))


def check(work,name,clips,partial=False):
    if name not in PANELS:
        raise ValueError(name)
    store=work/'primary'/(name+'.json')
    if not store.exists() and partial:
        return []
    record=load(store)
    rows=record['rows']
    assert record['key']==key(clips) and record['hash']==fingerprint(rows)
    assert len(rows)<=len(clips) and (partial or len(rows)==len(clips))
    for clip,row in zip(clips,rows):
        assert clip['sha256']==row['pcm']
    return rows


def main(work,model,panels):
    base=work/'primary'
    base.mkdir(exist_ok=True)
    with Recognizer(model/'runtime-2.2.1',model) as net:
        assert 'Vulkan' in net.backend
        for name in panels:
            assert name in PANELS
            clips=data(work,name)
            values=check(work,name,clips,True)
            spec=key(clips)
            t=time.monotonic()
            path=base/(name+'.json')
            print(name,len(values),len(clips),net.backend,flush=True)
            for clip in clips[len(values):]:
                text,trace=net.transcribe(raw(work,clip))
                values.append(dict(pcm=clip['sha256'],draft=text,retried=bool(trace.get('status'))))
                if len(values)%100==0 or len(values)==len(clips):
                    save(path,dict(key=spec,backend=net.backend,rows=values,hash=fingerprint(values)))
                    print(name,len(values),round(time.monotonic()-t,1),flush=True)
            check(work,name,clips)


if __name__=='__main__':
    assert __debug__
    main(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:])
