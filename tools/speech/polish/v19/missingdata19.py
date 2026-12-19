"""Generate frame targets from training meeting annotations and the frozen first pass."""
from pathlib import Path
from collections import Counter
import argparse,time
import numpy as np
from field19 import data,load,save,digest,fingerprint,letters,h
from phonetic13 import Index
from alignment19 import Alphabet,Track
from primary19 import PANELS,check
from traces19 import read
from absence19 import features
from score17 import align,omissions
from localization19 import parts


def turns(item):
    chars=letters(item['expected'])
    rows=[]
    q=0
    for a,b,p,n in item['spans']:
        rows.append(dict(lo=a/16,hi=b/16,speaker=p,text=chars[q:q+n]))
        q+=n
    assert q==len(chars)
    return dict(turns=rows)


def speech(item,draft,n):
    y=np.zeros((n,2),np.float32)
    y[:,1]=np.nan
    t=np.arange(n)
    ms=t//13*1000+np.minimum(985,t%13*80+35)
    for u in parts(turns(item),draft):
        if not u['seen']:
            y[(ms>=u['lo'])&(ms<u['hi']),0]=1.
    return y


def position(track,ref):
    units,_,path=track.hypotheses(ref)
    anchors=[(units[i].start,track.events[k].frame) for i,k in path]
    xp=[-1]+[i for i,t in anchors]+[len(ref)]
    fp=[-1]+[t for i,t in anchors]+[len(track.logp)]
    return np.interp(np.arange(len(ref)),xp,fp)


def local(track,ref,draft):
    # Approximate times for partial omissions in single-speaker clips.
    # These are training targets only. Evaluation counts literal recovery
    # from the final string independently of the estimated frame locations.
    n=len(track.logp)
    y=np.zeros((n,2),np.float32)
    gap=list(omissions(align(ref,draft)[1]))
    if gap:
        loc=position(track,ref)
        for a,b in gap:
            lo=max(0,round(loc[a])-2)
            hi=min(n,round(loc[b-1])+3)
            y[lo:hi,1]=1.
    return y


def build(work,models,reader,activity,partial=False):
    root=work/'missing'
    root.mkdir(exist_ok=True)
    idx=models/'model/readings.gz'
    alpha=Alphabet(Index(idx))
    stats=Counter()
    hashes={}
    days={s:set() for s in ('train','validation')}
    files=set()
    result=[]
    t=time.monotonic()
    for name in PANELS:
        clips=data(work,name)
        observations=check(work,name,clips,partial)
        if not observations:
            continue
        hashes[name]=dict(annotations=fingerprint(clips),drafts=fingerprint(observations),
                            trace=digest(work/'likelihood'/(name+'.json')))
        for i,(clip,obs,inputs) in enumerate(zip(clips,observations,read(work,name,reader,activity))):
            x=obs['draft']
            track=Track(alpha,inputs[0])
            track.simultaneous=inputs[1]
            ref=letters(clip['expected'])
            tag=clip['split']
            days[tag].add(clip['day'])
            assert clip['sha256'] not in files
            files.add(clip['sha256'])
            multi=name==PANELS[0]
            v=features(track,x)
            y=speech(clip,x,len(v)) if multi else local(track,ref,letters(x))
            hit=bool((y>0).any())
            key=tag+'/'+name
            result.append((v,y,tag,name,clip['sha256']))
            stats.update({key:1,key+'/hit':int(hit),key+'/frames':len(y),
                          key+'/positive':int((y>0).sum()),key+'/retry':int(obs['retried'])})
            if (not multi and tag=='train' and not hit and ref==letters(x) and len(ref)>=10
                    and int(clip['sha256'][:5],16)%5==0):
                # Dilute rare local omissions with a small proportion of
                # synthetic examples on clean training utterances only.
                seed=int(clip['sha256'][-8:],16)
                count=2+seed%5
                start=(seed//5)%(len(ref)-count+1)
                other=ref[:start]+ref[start+count:]
                aug=local(track,ref,other)
                if np.any(aug[:,1]):
                    result.append((features(track,other),aug,tag,'augmentation',clip['sha256']))
                    stats['augmented']+=1
            if not i%1500:
                print(name,i,dict(stats),round(time.monotonic()-t,1),flush=True)
        assert partial or len(observations)==len(clips)
    assert not days['train']&days['validation']
    print('final',dict(stats),round(time.monotonic()-t,1),flush=True)
    if partial:
        return
    m=root/'input.f32'
    code={f:digest(Path(__file__).with_name(f+'.py')) for f in ('absence19','alignment19','missingdata19')}
    with m.open('wb') as f:
        for x,y,*_ in result:
            f.write(np.hstack([x,y]).astype('<f4').tobytes())
    entries=[[len(x),*rest] for x,y,*rest in result]
    save(root/'input.json',dict(records=entries,stats=dict(stats),source=hashes,reader=reader,activity=activity,
                days={k:sorted(v) for k,v in days.items()},index=digest(idx),code=code,hash=digest(m)))


def samples(work,augmented):
    root=work/'missing'
    info=load(root/'input.json')
    f=root/'input.f32'
    assert digest(f)==info['hash']
    a=np.memmap(f,dtype='<f4',mode='r').reshape(-1,38)
    at=0
    records={'train':[],'validation':[]}
    for n,split,name,sha in info['records']:
        if name!='augmentation' or augmented:
            values=a[at:at+n]
            records[split].append((values[:,:36],values[:,36:],name,sha))
        at+=n
    assert at==len(a)
    return records,info


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('reader')
    p.add_argument('activity')
    p.add_argument('--partial',action='store_true')
    a=p.parse_args()
    build(a.work,a.parent,a.reader,a.activity,a.partial)
