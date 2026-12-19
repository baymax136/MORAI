"""Secondary ASR views for *training* a local edit verifier.
   
All alternatives are produced by the pinned local Qwen decoder on the
same recording. There is no prompt, external transcription or 4B teacher.
Training manifests stay separate from the benchmark observation cache.
"""
from pathlib import Path
import sys,time
from native19 import Recognizer,views
from primary19 import key,check
from field19 import data,digest,save,load,raw,fingerprint

TRAINING=('conference19','speech19','aishelltrain')


def specs(name,clips):
    if name not in TRAINING:
        raise ValueError('Only pinned training panels are permitted')
    return dict(**key(clips),code=digest(Path(__file__)),version=1,views=2 if name=='conference19' else 3)


def read(work,name,partial=False):
    clips=data(work,name)
    spec=specs(name,clips)
    path=work/'alternatives'/(name+'.json')
    if not path.exists() and partial:
        return []
    obj=load(path)
    rows=obj['rows']
    assert obj['key']==spec and obj['hash']==fingerprint(rows) and 'Vulkan' in obj['backend']
    assert (partial or len(rows)==len(clips)) and len(rows)<=len(clips)
    for row,clip in zip(rows,clips):
        assert row['pcm']==clip['sha256'] and len(row['views'])==len(row['retry'])==spec['views']
    return rows


def observations(work,name,partial=False):
    rows=read(work,name,partial)
    first=check(work,name,data(work,name),partial) if name=='conference19' else rows
    for base,z in zip(first,rows):
        assert base['pcm']==z['pcm']
        if name=='conference19':
            yield [base['draft'],*z['views']],bool(base['retried'] or any(z['retry']))
        else:
            yield z['views'],any(z['retry'])


def run(work,models,names):
    path=work/'alternatives'
    path.mkdir(exist_ok=True)
    with Recognizer(models/'runtime-2.2.1',models) as net:
        assert 'Vulkan' in net.backend
        for name in names:
            clips=data(work,name)
            spec=specs(name,clips)
            rows=read(work,name,True)
            out=path/(name+'.json')
            t=time.monotonic()
            print('start',name,len(rows),len(clips),net.backend,flush=True)
            for z in clips[len(rows):]:
                alternatives=list(views(raw(work,z)))[-spec['views']:]
                batch=[net.transcribe(v) for v in alternatives]
                rows.append(dict(pcm=z['sha256'],views=[x for x,meta in batch],
                                 retry=[bool(meta['status']) for x,meta in batch]))
                if not len(rows)%100 or len(rows)==len(clips):
                    save(out,dict(key=spec,backend=net.backend,rows=rows,hash=fingerprint(rows)))
                    print(name,len(rows),round(time.monotonic()-t,2),flush=True)
            assert len(read(work,name))==len(clips)


if __name__=='__main__':
    assert __debug__
    run(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:])

