"""Build numeric pair features on training days and speakers only.

Labels need a net reduction in errors AND an exact, contiguous rendering of
the proposed word at the aligned position. An otherwise better sentence
with a spurious word is never a positive. Other views can be a temporary
anchor in training, never for checkpoint selection or blind evaluation.
"""
import argparse,time
from pathlib import Path
from collections import Counter
import numpy as np
from field19 import load,save,h,digest,data,fingerprint,letters
from frames19 import read_frames
from rankviews19 import TRAINING,observations
from score17 import align,exact_span

BATCH=400


def split(row,name,hold):
    if name=='conference19':
        return row['split']
    if name=='aishelltrain':
        held=int(h(row['speaker'])[:5],16)%19<hold
    else:
        assert name=='speech19'
        held=row['speaker'] in (5,14,13)
    return 'validation' if held else 'train'


def targets(ref,change):
    before=align(ref,change.x)[0]
    after,path,extra=align(ref,change.y)
    gain=before-after
    positions={j:i for i,j in enumerate(path) if j>=0}
    start=positions.get(change.a,-1)
    end=start+change.c-change.a
    match=bool(start>=0 and end<=len(path) and exact_span(path,start,end))
    return gain,int(gain>0 and match)


def options(views,tag):
    from choices19 import choices
    seen=set()
    for i,x in enumerate(views):
        if i and tag!='train':
            break
        others=[v for j,v in enumerate(views) if j!=i]
        for choice in choices(x,others,challenge=True):
            key=(choice.x,choice.y,choice.a)
            if key not in seen:
                seen.add(key)
                yield choice,i


def source(parent,work,reader):
    folder=work/reader
    j=load(folder/'train.json')
    assert digest(folder/'reader.safetensors')==j['weights']
    return dict(reader=j['weights'],hold=j['hold'],parent=digest(parent/'release.sha256'),
                method={k:digest(Path(__file__).with_name(k+'.py')) for k in
                  ('choices19','choicedata19','alignment19','ctc19','rankviews19')})


def descriptors(work,name,src,limit):
    rows=data(work,name)
    views=list(observations(work,name,limit))
    if len(views)!=len(rows):
        assert limit and len(views)<len(rows)
        views=views[:len(views)//BATCH*BATCH]
    for i in range(0,len(views),BATCH):
        inputs=views[i:i+BATCH]
        clips=rows[i:i+len(inputs)]
        key=dict(**src,panel=name,first=i,count=len(inputs),draft=fingerprint(inputs),source=fingerprint(clips),
                 features=load(work/'layers'/(name+'.json'))['hash'])
        f=work/'rankdata'/(name+'-'+str(i))
        yield i,clips,inputs,key,f


def build(args):
    import torch
    from safetensors.torch import load_file
    from baseline19 import load18
    from ctc19 import Reader
    from choices19 import describe
    from alignment19 import Alphabet,Track
    from weights19 import READER,TAPS
    work=args.work
    torch.set_num_threads(3)
    src=source(args.parent,work,args.reader)
    editor=load18(args.parent)[0]
    alpha=Alphabet(editor.index)
    net=Reader(**READER).cuda().eval()
    net.load_state_dict(load_file(str(work/args.reader/'reader.safetensors')))
    (work/'rankdata').mkdir(exist_ok=True)
    begin=time.monotonic()
    for name in args.panels:
        frames=None
        for i,rows,views,key,path in descriptors(work,name,src,args.partial):
            f=path.with_suffix('.npz')
            desc=path.with_suffix('.json')
            if desc.is_file():
                prev=load(desc)
                assert prev['key']==key and digest(f)==prev['blob']
                continue
            if frames is None:
                levels,frames=read_frames(work,name)
                assert tuple(levels)==TAPS
            examples=[]
            stats=Counter()
            for j,(row,(heard,retried)) in enumerate(zip(rows,views,strict=True)):
                if retried:
                    continue
                tag=split(row,name,src['hold'])
                group=list(options(heard,tag))
                if not group:
                    continue
                check,x=frames[i+j]
                assert check==row
                with torch.inference_mode():
                    evidence=net(torch.tensor(x,device='cuda')[None])[0].log_softmax(-1).cpu().numpy()
                track=Track(alpha,evidence)
                ref=letters(row['expected'])
                for item,anchor in group:
                    v=describe(editor,track,item)
                    if v is None:
                        continue
                    delta,positive=targets(ref,item)
                    examples.append((v,[i+j,int(tag=='validation'),anchor,positive,delta,item.c-item.b]))
                    prefix=tag+('/permuted' if anchor else '/primary')
                    stats.update({prefix:1,prefix+'/good':positive,prefix+'/worse':int(delta<0)})
            tmp=f.with_suffix('.partial')
            with tmp.open('wb') as stream:
                np.savez(stream,x=np.asarray([u for u,v in examples],dtype='<f4').reshape(-1,93),
                         meta=np.asarray([v for u,v in examples],dtype='<i4').reshape(-1,6))
            tmp.replace(f)
            save(desc,dict(key=key,counts=dict(stats),blob=digest(f)))
            print(name,i+len(rows),len(examples),dict(stats),round(time.monotonic()-begin,2),flush=True)


def samples(work,parent,reader,panels=TRAINING,partial=False):
    src=source(parent,work,reader)
    history={}
    partitions={s:set() for s in ('train','validation')}
    pcm={s:set() for s in partitions}
    xs=[];ys=[]
    for label,name in enumerate(panels):
        assert name in TRAINING
        for i,rows,views,key,path in descriptors(work,name,src,partial):
            f=path.with_suffix('.npz')
            desc=load(path.with_suffix('.json'))
            assert desc['key']==key and desc['blob']==digest(f)
            history[path.name]=digest(path.with_suffix('.json'))
            with np.load(f,allow_pickle=False) as items:
                x=items['x']
                y=items['meta']
            for item in rows:
                group=split(item,name,src['hold'])
                partitions[group].add(h(letters(item['expected'])))
                pcm[group].add(item['sha256'])
            assert len(x)==len(y) and not np.any((y[:,1]==1)&(y[:,2]!=0))
            for j,held,*_ in y:
                assert held==int(split(rows[j-i],name,src['hold'])=='validation')
            xs.append(x)
            ys.append(np.column_stack([y,np.full(len(y),label)]))
    assert not partitions['train']&partitions['validation'] and not pcm['train']&pcm['validation']
    registry=dict(source=src,panels=list(panels),blocks=history,
                  labels={k:sorted(v) for k,v in partitions.items()},pcm={k:sorted(v) for k,v in pcm.items()})
    return np.vstack(xs),np.vstack(ys),registry


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('reader')
    p.add_argument('panels',choices=TRAINING,nargs='+')
    p.add_argument('--partial',action='store_true')
    build(p.parse_args())

