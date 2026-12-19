"""Offline blind observations. Cache only under WORK, one row per source audio."""
from pathlib import Path
import argparse,json,time,sys
from audio18 import Recognizer,views,WEIGHTS,LIBRARY,MAX_PCM
from field19 import data,raw,digest,save,fingerprint,load


def load_run(work,name,kind,allow_partial=False):
    path=work/'observations'/(name+'-'+kind+'.json')
    doc=load(path)
    clips=data(work,name)
    assert doc['source']==fingerprint([x['sha256'] for x in clips])
    assert doc['model']==WEIGHTS and doc['engine']==LIBRARY and 'Vulkan' in doc['backend']
    assert len(doc['rows'])<=len(clips) and (allow_partial or len(doc['rows'])==len(clips))
    for row,clip in zip(doc['rows'],clips):
        assert row['key']==clip['sha256']
    return doc


def run(args):
    work=args.work
    with Recognizer(args.bin,args.models) as model:
        if 'Vulkan' not in model.backend:
            raise RuntimeError('Expected Vulkan')
        for name in args.panels:
            kind=args.kind
            folder=work/'observations'
            path=folder/(name+'-'+kind+'.json')
            clips=data(work,name)
            dep=Path(__file__).with_name('listen19.py' if kind=='segments' else 'record19.py')
            meta=dict(source=fingerprint([x['sha256'] for x in clips]),model=WEIGHTS,engine=LIBRARY,
                      backend=model.backend,script=digest(dep),kind=kind)
            rows=[]
            if path.exists():
                doc=load_run(work,name,kind,True)
                rows=doc.pop('rows')
                assert doc==meta
            print('start',name,kind,len(clips),len(rows),model.backend,flush=True)
            start=time.monotonic()
            for clip in clips[len(rows):]:
                pcm=raw(work,clip)
                t0=time.perf_counter()
                if kind=='whole':
                    if len(pcm)>MAX_PCM:
                        raise ValueError(len(pcm))
                    heard=[model.decode(v) for v in views(pcm)]
                elif kind=='segments':
                    from listen19 import separate
                    heard=separate(model,pcm)
                elif kind=='first':
                    heard=[model.decode(pcm)]
                else:
                    raise ValueError(kind)
                rows.append(dict(key=clip['sha256'],heard=heard,ms=round(1000*(time.perf_counter()-t0),2)))
                if len(rows)%48==0 or len(rows)==len(clips):
                    save(path,dict(meta,rows=rows))
                    print(kind,name,len(rows),round(time.monotonic()-start,2),flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    cli=argparse.ArgumentParser()
    for name in ('work','bin','models'):
        cli.add_argument(name,type=Path)
    cli.add_argument('kind',choices=('whole','segments','first'))
    cli.add_argument('panels',nargs='+')
    run(cli.parse_args())

