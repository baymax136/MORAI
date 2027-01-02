"""Evaluate independent synchronized channels. Never route the close mic into the far decoder."""
import argparse
from collections import Counter,defaultdict
from pathlib import Path
import numpy as np
from score17 import align,omissions,exact_span
from score19 import paired_data,matrix,tabulate,BASE,HAN,RESERVE,LABELS
from twins19 import PAIRS
from field19 import load,save,data,letters,digest,fingerprint


def pairs(work,split):
    lock=load(work/f'twins-{split}.json')
    assert lock['split']==split
    near,far=PAIRS[split]
    arms={key:data(work,key) for key in (near,far)}
    seen=set()
    for key,entries in arms.items():
        assert len(entries)==lock['n']
        assert fingerprint(entries)==lock['panels'][key]['rows']
        assert fingerprint([e['sha256'] for e in entries])==lock['panels'][key]['sha']
        assert fingerprint([e['expected'] for e in entries])==lock['references']
        assert len({letters(e['expected']) for e in entries})==len(entries)
        for row in entries:
            assert row['sha256'] not in seen
            seen.add(row['sha256'])
    for a,b in zip(*arms.values(),strict=True):
        assert all(a[k]==b[k] for k in a if k not in ('audio','sha256'))
    return lock,arms


def intervals(label,close,far):
    """Secondary check with exact contiguous neighbours in the same close-mic transcript."""
    ref,near,x=map(letters,(label,close,far))
    _,ni,_=align(ref,near)
    _,fi,_=align(ref,x)
    for a,b in omissions(fi):
        if not HAN.fullmatch(ref[a:b]):
            continue
        supported=exact_span(ni,a,b)
        bounds=(max(0,a-2),min(len(ref),b+2))
        anchored=(supported and bounds[1]-bounds[0]>=b-a+2 and exact_span(ni,*bounds)
                  and (a==0 or fi[a-1]>=0) and (b==len(ref) or fi[b]>=0))
        yield a,b,supported,anchored


def recovery(records,arm,near):
    """A 'marked' result describes an utterance, not a claim of correct localization."""
    events={k:Counter() for k in ('all','corroborated','anchored','other')}
    details=[]
    for j,(row,alt) in enumerate(zip(arm,near,strict=True)):
        ref=letters(row['expected'])
        assert row['expected']==alt['expected']
        x=letters(row['input'])
        before=align(ref,x)[0]
        spans=list(intervals(ref,alt['input'],row['input']))
        if not spans:
            continue
        out={k:align(ref,letters(y))[:2] for k,y in row['output'].items()}
        info=row['audit']
        triggered=bool(info.get('possibleMulti'))
        accepted=bool(info.get('accepted'))
        done=bool(info.get('manual'))
        for name,pool in (('all',spans),('corroborated',[s for s in spans if s[2]]),
                          ('anchored',[s for s in spans if s[3]]),('other',[s for s in spans if not s[2]])):
            if not pool:
                continue
            counts=events[name]
            counts.update(rows=1,markedRows=int(triggered),acceptedRows=int(accepted),manualRows=int(done),
                          gaps=len(pool),characters=sum(b-a for a,b,*_ in pool),
                          four=sum(b-a>=4 for a,b,*_ in pool))
            for k,(err,idx) in out.items():
                hits=[(a,b) for a,b,*_ in pool if exact_span(idx,a,b)]
                counts[k+'Restored']+=len(hits)
                counts[k+'RecoveredCharacters']+=sum(b-a for a,b in hits)
                counts[k+'WithFewerErrors']+=len(hits)*int(err<before)
                counts[k+'WorseRows']+=int(err>before)
                counts[k+'BetterRows']+=int(err<before)
                if k=='auto':
                    counts['acousticRestored']+=int(accepted)*len(hits)
                    counts['manualOnly']+=int(done and not accepted)
        for a,b,same,stable in spans:
            success=[k for k,(_,idx) in out.items() if exact_span(idx,a,b)]
            details.append(dict(id=j,interval=[a,b],supported=same,anchored=stable,marked=triggered,
                                manual=done,accepted=accepted,restored=success))
    assert events['all']['gaps']==events['corroborated']['gaps']+events['other']['gaps']
    for z in events.values():
        assert not z[BASE+'Restored']
    return dict(counts={k:dict(v) for k,v in events.items()},spans=details)


def clustered(vec,sessions,label,control,seed=7058,n=5000):
    """Resample conversation sessions, retaining all utterances within each draw."""
    rng=np.random.default_rng(seed)
    records=defaultdict(lambda:np.zeros(4,dtype=np.int64))
    for row,key in zip(vec,sessions,strict=True):
        records[key]+=[row[label]['characters'],row[label]['edits']-row[control]['edits'],
                       row[label]['exact']-row[control]['exact'],1]
    array=np.stack(list(records.values()))
    draws=rng.integers(0,len(array),size=(n,len(array)))
    samples=array[draws].sum(1)
    assert (samples[:,0]>0).all() and (samples[:,3]>0).all()
    def interval(metric):
        return [round(float(v),5) for v in np.quantile(metric,[.025,.975])]
    return dict(sessions=len(records),samples=n,seed=seed,
                deltaCer95=interval(100*samples[:,1]/samples[:,0]),
                deltaExact95=interval(100*samples[:,2]/samples[:,3]))


def evaluate(work,version,split,dev=False):
    lock,arms=pairs(work,split)
    records={}
    panels={}
    paired={}
    for key,entries in arms.items():
        rows,records[key]=paired_data(work,version,key,dev)
        assert records[key]['audio']==lock['panels'][key]['sha']
        assert records[key]['labels']==lock['references']
        seq,alarms=matrix(rows)
        panels[key]=tabulate(key,seq,alarms)
        sessions=[z['session'] for z in entries]
        assert lock['sessions']==len(set(sessions))
        panels[key]['clustered']={k:clustered(seq,sessions,'auto',k) for k in (BASE,'1.8','4B') if k in seq[0]}
        paired[key]=rows
    assert all(len({z[k] for z in records.values()})==1 for k in ('model','files','script'))
    near,far=PAIRS[split]
    recovered={}
    for key,other in ((far,near),(near,far)):
        recovered[key]=recovery(records,paired[key],paired[other])
        counts=recovered[key]['counts']
        a=counts['all']
        for k,v in panels[key]['metrics'].items():
            assert a['gaps']==v['hanSpans'] and a[k+'Restored']==v['hanRestored']
        print(key,[(k,z.get('gaps',0),z.get('markedRows',0),z.get('autoRestored',0)) for k,z in counts.items()])
    return dict(records=records,panels=panels,recovery=recovered,lock=lock,scoring=digest(Path(__file__)))


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('version')
    p.add_argument('split',choices=PAIRS)
    p.add_argument('--dev',action='store_true')
    p.add_argument('--output',type=Path,required=True)
    args=p.parse_args()
    if args.dev and args.split!='Eval':
        raise ValueError('Only Eval may omit a control')
    save(args.output,evaluate(args.work,args.version,args.split,args.dev))
