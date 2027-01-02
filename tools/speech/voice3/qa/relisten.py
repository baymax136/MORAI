"""Collect a second acoustic view, and a third only on disagreement. No transcript labels."""
from pathlib import Path
import sys, time, json
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from recognize import rows, raw, resume, digest
from speech import Recognizer, utter
from audio18 import views


def collect(work,root,keys):
    with Recognizer(root/'sayit/runtime-2.2.1',root/'sayit') as rec:
        print('backend',rec.backend)
        for key in keys:
            clips=rows(work,key)
            draft=resume(work/f'spoken-{key}.jsonl')
            assert all(x['sha256']==y['sha256'] for x,y in zip(clips,draft,strict=True))
            output=work/f'alternate-{key}.jsonl'
            start=time.perf_counter()
            done=resume(output)
            assert all(x['sha256']==y['sha256'] and x['source']==digest(y['text']) for x,y in zip(done,draft))
            with output.open('a',encoding='utf8') as f:
                for i,c in enumerate(clips[len(done):],len(done)):
                    s=draft[i]['text']
                    info=dict(sha256=c['sha256'],source=digest(s),extra=[])
                    if draft[i]['segments']==1 and s:
                        pcm=raw(work,c)
                        alternatives=iter(views(pcm))
                        next(alternatives)
                        a=utter(rec,next(alternatives))
                        info['extra']=[a]
                        if s!=a:
                            info['extra'].append(utter(rec,next(alternatives)))
                    print(json.dumps(info,ensure_ascii=False),file=f,flush=True)
                    if (i+1)%100==0 or i==len(clips)-1:
                        print(key,i+1,len(clips),round(time.perf_counter()-start,2),flush=True)


if __name__=='__main__':
    collect(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:])
