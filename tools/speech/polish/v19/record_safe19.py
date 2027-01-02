"""Resumable measurement. Only retry truncated ASR, never exclude an utterance."""
import time,sys
from pathlib import Path
from field19 import load,data,save,digest,fingerprint,raw
from record19 import load_run,WEIGHTS,LIBRARY,views
from native19 import Recognizer


def record(work,binpath,models,panels):
    with Recognizer(binpath,models) as net:
        assert 'Vulkan' in net.backend
        for name in panels:
            path=work/'observations'/(name+'-whole.json')
            clips=data(work,name)
            legacy=digest(Path(__file__).with_name('record19.py'))
            rows=[]
            if path.exists():
                doc=load_run(work,name,'whole',True)
                assert doc['script']==legacy and doc['kind']=='whole'
                rows=doc['rows']
                if len(rows)==len(clips):
                    continue
            meta=dict(kind='whole',source=fingerprint([z['sha256'] for z in clips]),model=WEIGHTS,
                      engine=LIBRARY,backend=net.backend,script=legacy,retry=digest(Path(__file__).with_name('native19.py')),
                      resume=digest(Path(__file__)))
            print('resume',name,len(rows),len(clips),flush=True)
            start=time.perf_counter()
            for row in clips[len(rows):]:
                wave=raw(work,row)
                t=time.perf_counter()
                heard=[]
                recovery={}
                for i,view in enumerate(views(wave)):
                    text,stats=net.transcribe(view)
                    heard.append(text)
                    if stats['status']:
                        print('retry',name,len(rows),i,stats,flush=True)
                        recovery[str(i)]=stats
                rows.append(dict(key=row['sha256'],heard=heard,recovery=recovery,ms=round((time.perf_counter()-t)*1000,2)))
                if len(rows)%24==0 or len(rows)==len(clips):
                    save(path,dict(meta,rows=rows))
                    print(name,len(rows),round(time.perf_counter()-start,2),flush=True)


if __name__=='__main__':
    assert __debug__
    record(*map(Path,sys.argv[1:4]),sys.argv[4:])
