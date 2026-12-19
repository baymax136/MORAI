"""Training-day labels at each text boundary. No evaluation or 4B transcripts."""
from pathlib import Path
from collections import Counter
import time,sys,re
import numpy as np
from field19 import data,letters,digest,save,load,fingerprint
from rankviews19 import observations
from traces19 import read
from alignment19 import Track,Alphabet
from phonetic13 import Index
from junction19 import intervals,secondary
from score17 import align

PANEL='conference19'


def labels(ref,x,others):
    """Exact backtracking on the current draft, with right-biased tie resolution."""
    _,match,extra=align(ref,x)
    y=np.zeros((len(x)+1,4),'f')
    q=k=0
    while q<len(match):
        k+=extra[q]
        if match[q]==-1:
            j=q+1
            while j<len(match) and match[j]==-1 and not extra[j]:
                j+=1
            y[k,0]=1.
            if j-q>=2:
                y[k,1]=1.
                # A harder target is whether another reading got it right
                # at the actual position, not whether the word appears anywhere.
                y[k,3]=any(all(v>=0 for v in z[q:j]) and z[j-1]-z[q]==j-1-q
                           for z in others)
            q=j
        else:
            if match[q]==-2:
                y[k,2]=1.
            else:
                assert match[q]==k
            k+=1
            q+=1
    assert k+extra[-1]==len(x)
    return y


def observations_meta(work,parent,reader,activity):
    root=Path(__file__).parent
    sources=[work/'likelihood'/(PANEL+'.json'),work/'alternatives'/(PANEL+'.json'),
             work/'primary'/(PANEL+'.json'),parent/'model/readings.gz']
    return dict(reader=reader,activity=activity,files=[digest(p) for p in sources],
                raw=fingerprint(data(work,PANEL)),scripts={p:digest(root/(p+'.py')) for p in
                ('junction19','junctiondata19','rankviews19','alignment19')})


def build(work,parent,reader,activity):
    root=work/'junction'
    root.mkdir(exist_ok=True)
    alpha=Alphabet(Index(parent/'model/readings.gz'))
    f=root/'data.fp16'
    desc=root/'data.json'
    days={k:set() for k in ['train','validation']}
    clips=data(work,PANEL)
    metadata=observations_meta(work,parent,reader,activity)
    if f.is_file() and desc.is_file():
        prior=load(desc)
        assert metadata==prior['sources'] and digest(f)==prior['hash']
        print('Cached',prior['counts'],flush=True)
        return
    stats=Counter()
    parts=[]
    start=time.monotonic()
    with f.open('wb') as out:
        for i,(clip,(views,retry),(lp,side)) in enumerate(zip(clips,observations(work,PANEL),
                                                   read(work,PANEL,reader,activity),strict=True)):
            ref=letters(clip['expected'])
            split=clip['split']
            days[split].add(clip['day'])
            track=Track(alpha,lp)
            track.simultaneous=side
            hypotheses=[letters(v) for v in views]
            maps=[align(ref,t)[1] for t in hypotheses]
            for j,text in enumerate(views):
                if j and (split!='train' or hypotheses[j] in hypotheses[:j]):
                    continue
                got=intervals(track,text,round(1000*clip['seconds']))
                if not got or got[0]!=hypotheses[j]:
                    continue
                x,spans,base=got
                other=[k for k in range(3) if k!=j]
                vec=secondary(track,x,spans,base,[views[k] for k in other])
                y=labels(ref,x,[maps[k] for k in other])
                joined=np.hstack([vec,y]).astype('<f2')
                assert joined.shape==(len(x)+1,88) and np.isfinite(joined).all()
                out.write(joined.tobytes())
                parts.append([len(joined),split,i,j,clip['sha256']])
                stats.update({split:1,split+'/any':int(y[:,0].sum()),split+'/gap':int(y[:,1].sum()),
                             split+'/recalled':int(y[:,3].sum()),split+'/spots':len(y)})
            if i%500==0:
                print(i,dict(stats),round(time.monotonic()-start,1),flush=True)
    assert not days['train']&days['validation']
    save(desc,dict(records=parts,counts=dict(stats),sources=metadata,hash=digest(f),
                   days={k:sorted(v) for k,v in days.items()}))
    print('done',stats,round(time.monotonic()-start,2))


def samples(work):
    folder=work/'junction'
    info=load(folder/'data.json')
    path=folder/'data.fp16'
    assert digest(path)==info['hash']
    x=np.memmap(path,'<f2','r').reshape(-1,88)
    at=0
    result={'train':[],'validation':[]}
    for n,split,i,j,h in info['records']:
        seq=x[at:at+n].astype('f')
        result[split].append((seq[:,:84],seq[:,84:],i,j,h))
        at+=n
    assert at==len(x)
    return info,result


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]),Path(sys.argv[2]),*sys.argv[3:])
