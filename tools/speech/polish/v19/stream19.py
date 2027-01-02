"""Independent re-use of every eligible new single-channel clip in actual 3.2 s blocks.

Run as a separate process so registering these additional input panels
does not alter the original chunk study. No audio or words are removed.
"""
import argparse
from pathlib import Path
import chunks19
import blockbench19 as scoring
from field19 import load,save,digest,data,fingerprint
from bounded19 import exclusive,run_batch
from audio18 import MAX_PCM

QUOTA={'freshroom19':2364,'freshweb19':1109,'freshlive19':1091,'arrayreserve19':171}
SPLITS={'chopped-'+k:{k:n} for k,n in QUOTA.items()}


def register():
    for name,subset in SPLITS.items():
        assert chunks19.GROUPS.setdefault(name,subset)==subset


def seal(work):
    register()
    sources=set()
    entries={}
    for label,quota in SPLITS.items():
        panel=next(iter(quota))
        record=chunks19.freeze(work,label)
        keep={z['sha256'] for z in data(work,panel)
              if 32*(chunks19.STEP+chunks19.MINIMUM)<=(work/z['audio']).stat().st_size<=MAX_PCM}
        assert keep=={z['pcm'] for z in record['rows']} and not keep & sources
        sources.update(keep)
        entries[label]=dict(n=len(keep),manifest=record['selection'])
    assert len(sources)==sum(QUOTA.values())==4735
    return dict(total=len(sources),panels=entries,method=digest(Path(__file__)),
                algorithm=digest(Path(chunks19.__file__)),measurement=digest(Path(scoring.__file__)))


def control(args):
    expected=load(args.parent/'corpus18.json')['sayit']
    for name in args.splits:
        src=scoring.proof(args.work,name)
        drafts=[v['draft'] for v in chunks19.load_drafts(args.work,name)['rows']]
        path=scoring.file(args,name,'4B')
        rows=[]
        if path.is_file():
            previous=scoring.checked(path,src)
            assert previous['meta']==expected
            rows=previous['rows']
        with exclusive(args.work):
            for j in range(len(rows),len(drafts),384):
                inputs={str(i):t for i,t in enumerate(drafts[j:j+384],j)}
                jobs={k:x for k,x in inputs.items() if x.strip()}
                result=run_batch(args,expected,jobs) if jobs else {}
                rows.extend(result[k] if x.strip() else dict(text='',ms=0) for k,x in inputs.items())
                save(path,dict(inputs=src,outputs=fingerprint(rows),rows=rows,meta=expected))
                print(name,'4B',len(rows),flush=True)
        capped=[i for i,z in enumerate(rows) if z.get('capped')]
        assert len(drafts)==len(rows) and all(rows[i]['text']==drafts[i] for i in capped)
        print(name,'capped',len(capped),flush=True)


def verify(work):
    entry=seal(work)
    for name,meta in entry['panels'].items():
        src=scoring.proof(work,name)
        draft=chunks19.load_drafts(work,name)
        assert src['n']==meta['n']
        meta.update(inputs=draft['outputs'],calls=sum(len(t['sizes']) for t in draft['rows']),
                    retries=sum(t['retry'] for t in draft['rows']))
        for engine in ('1.8','4B'):
            path=work/'blocks'/(name+'-'+engine+'.json')
            doc=scoring.checked(path,src)
            assert len(doc['rows'])==src['n']
            meta[engine]=doc['outputs']
            if engine=='4B':
                capped=[i for i,t in enumerate(doc['rows'])if t.get('capped')]
                assert all(doc['rows'][i]['text']==draft['rows'][i]['draft'] for i in capped)
                meta['capped']=capped
    return entry


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit'):
        p.add_argument(key,type=Path)
    p.add_argument('task',choices=('prepare','Qwen','4B','1.8','auto','score','verify'))
    p.add_argument('splits',nargs='*')
    p.add_argument('--version',default='release')
    p.add_argument('--output',type=Path)
    p.add_argument('--model',type=Path)
    args=p.parse_args()
    register()
    args.splits=args.splits or list(SPLITS)
    assert set(args.splits)<=SPLITS.keys()
    if args.task=='prepare':
        print(seal(args.work))
    elif args.task=='Qwen':
        chunks19.record(args.work,args.sayit,args.splits)
    elif args.task=='4B':
        control(args)
    elif args.task=='verify':
        print(verify(args.work))
    elif args.task=='score':
        scoring.report(args)
    else:
        scoring.run(args)

