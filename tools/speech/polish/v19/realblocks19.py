"""All eligible recordings from the confirmation set, re-read in consecutive
3.2-second blocks. Register independently of the earlier 4,735-clip study.

The WAV and submitted draft follow the published short-turn API. Never
expose the artificial partition, reference, or even a seam count to inference.
This is a second condition on the same recordings, not additional microphones.
"""
from pathlib import Path
import argparse
import chunks19
import blockbench19
import stream19
from field19 import digest,fingerprint,load,save,data
from audio18 import MAX_PCM

QUOTA={'latestroom19':382,'latestnet19':2068,'latestlive19':3731,'finaloral19':885}
SPLITS={'partition-'+k:{k:n}for k,n in QUOTA.items()}
TOTAL=7066


def register():
    for name,entry in SPLITS.items():
        assert chunks19.GROUPS.setdefault(name,entry)==entry


def freeze(w):
    register()
    result={}
    used=set()
    for name,config in SPLITS.items():
        panel,n=next(iter(config.items()))
        entries=chunks19.freeze(w,name)
        chosen={z['pcm'] for z in entries['rows']}
        eligible={row['sha256']for row in data(w,panel)
                  if 32*(chunks19.STEP+chunks19.MINIMUM)<=(w/row['audio']).stat().st_size<=MAX_PCM}
        assert chosen==eligible and n==len(chosen) and not chosen&used
        used|=chosen
        result[name]=dict(panel=panel,n=n,manifest=entries['selection'])
    assert len(used)==TOTAL
    return dict(total=len(used),panels=result,assets=fingerprint(sorted(used)),
                script=digest(Path(__file__)),chunks=digest(Path(chunks19.__file__)),
                control=digest(Path(stream19.__file__)),benchmark=digest(Path(blockbench19.__file__)))


def verify(w):
    doc=freeze(w)
    for key,base in doc['panels'].items():
        draft=chunks19.load_drafts(w,key)
        proof=blockbench19.proof(w,key)
        assert base['manifest']==proof['set'] and base['n']==proof['n']
        base.update(inputs=draft['outputs'],calls=sum(len(t['sizes'])for t in draft['rows']),
                    retries=sum(t['retry'] for t in draft['rows']))
        for engine in ('1.8','4B'):
            path=w/'blocks'/(key+'-'+engine+'.json')
            out=blockbench19.checked(path,proof)
            assert len(out['rows'])==base['n']
            base[engine]=out['outputs']
            if engine=='4B':
                capped=[i for i,row in enumerate(out['rows']) if row.get('capped')]
                assert all(out['rows'][i]['text']==draft['rows'][i]['draft']for i in capped)
                base['capped']=capped
    return doc


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit'):
        p.add_argument(key,type=Path)
    p.add_argument('task',choices=('seal','Qwen','4B','1.8','auto','score','verify'))
    p.add_argument('--model',type=Path)
    p.add_argument('--version',default='ship')
    p.add_argument('--output',type=Path)
    args=p.parse_args()
    register()
    args.splits=list(SPLITS)
    source=freeze(args.work)
    path=args.work/'partition-plan.json'
    if args.task=='seal':
        if not path.exists():save(path,source)
        print(source['total'],digest(path),flush=True)
    assert source==load(path)
    if args.task=='Qwen':chunks19.record(args.work,args.sayit,args.splits)
    if args.task=='4B':stream19.control(args)
    if args.task in ('auto','1.8'):blockbench19.run(args)
    if args.task=='verify':
        proof=verify(args.work)
        save(args.work/'partition-inputs.json',proof)
        print(proof['total'],fingerprint(proof),flush=True)
    if args.task=='score':
        assert verify(args.work)==load(args.work/'partition-inputs.json')
        blockbench19.report(args)

