"""Position training on genuine first drafts and their paired ASR rereads.

Prepare one immutable feature table per training source. Assemble them in
an isolated directory for the same loss, snapshot selection and architecture
as junctiontrain19. All model selection uses first drafts on the original
held-out meeting days. No benchmark observations are accepted.
"""
from collections import Counter
from pathlib import Path
import argparse,shutil,time
import numpy as np
from alignment19 import Alphabet,Track
from phonetic13 import Index
from field19 import load,save,data,digest,fingerprint,letters
from junctiondata19 import labels
from junction19 import intervals,secondary
from lattice19 import replace
from choicedata19 import split
from score17 import align

TRAIN=('conference19','speech19','aishelltrain','extension')
CODES=('pathdata19','lattice19','alignment19','junctiondata19','junction19','choicedata19',
       'rankviews19','record19','ctc19','speaker19','traces19','frames19','sequences19')
READER='dual17'
SPEAKER='poly44'


def material(work,parent,panel):
    from rankviews19 import observations
    from record19 import load_run
    if panel not in TRAIN:
        raise ValueError('Unknown training panel')
    source=work if panel!='extension' else work/panel
    tag=panel if panel!='extension' else TRAIN[0]
    ref=data(source,tag)
    if panel=='extension':
        held={z['day'] for z in data(work,TRAIN[0]) if z['split']=='validation'}
        assert all(z['split']=='train' and z['day'] not in held for z in ref)
        doc=load_run(source,tag,'whole')
        observed=[z['heard'] for z in doc['rows']]
        script=digest(Path(__file__).with_name('record19.py'))
        assert doc['script']==script
    else:
        observed=[s for s,retry in observations(work,tag)]
    assert len(observed)==len(ref) and all(len(z)==3 for z in observed)
    cfg=load(work/READER/'train.json')
    groups=[split(z,tag,cfg['hold']) for z in ref]
    desc=load(source/'layers'/(tag+'.json'))
    assert desc['source']==fingerprint([z['sha256'] for z in ref])
    files=[work/READER/'reader.safetensors',work/SPEAKER/'speaker.safetensors']
    for file in files:
        assert digest(file)==load(file.parent/'train.json')['weights']
    proof=dict(panel=panel,manifest=fingerprint(ref),draft=fingerprint(observed),groups=fingerprint(groups),
               code={name:digest(Path(__file__).with_name(name+'.py')) for name in CODES},
               params=[digest(p) for p in files],features=desc['hash'],
               readings=digest(parent/'model/readings.gz'))
    return (source,tag),ref,observed,groups,proof


def raw_frames(work,source,tag,batch=24):
    import torch
    from frames19 import read_frames
    from safetensors.torch import load_file
    from ctc19 import Reader
    from speaker19 import Concurrency
    from weights19 import SPEAKER as config,TAPS,READER as arch
    torch.set_num_threads(2)
    first=Reader(**arch).cuda().eval()
    second=Concurrency(**config).cuda().eval()
    first.load_state_dict(load_file(str(work/READER/'reader.safetensors')))
    second.load_state_dict(load_file(str(work/SPEAKER/'speaker.safetensors')))
    levels,items=read_frames(source,tag)
    assert tuple(levels)==TAPS
    for i in range(0,len(items),batch):
        chunk=items[i:i+batch]
        with torch.inference_mode():
            x=torch.nn.utils.rnn.pad_sequence([torch.tensor(v) for _,v in chunk],batch_first=True).cuda()
            sizes=torch.tensor([len(v) for _,v in chunk],device='cuda')
            mask=torch.arange(x.shape[1],device='cuda')[None,:]<sizes[:,None]
            p=torch.cat((first(x).log_softmax(-1),second(x,mask).sigmoid()),-1)
            y=p.half().float().cpu().numpy()
        for k,(_,v) in enumerate(chunk):
            q=y[k,:len(v)]
            assert q.shape==(len(v),415) and np.isfinite(q).all()
            yield q[:,:412],q[:,412:]


def build(work,parent,panel):
    from traces19 import read
    source,ref,observed,groups,proof=material(work,parent,panel)
    folder=work/'paths'
    folder.mkdir(exist_ok=True)
    out=folder/(panel+'.fp16')
    meta=out.with_suffix('.json')
    if meta.is_file():
        obj=load(meta)
        assert proof==obj['key'] and digest(out)==obj['hash']
        print('cached',panel,obj['counts'],flush=True)
        return
    alpha=Alphabet(Index(parent/'model/readings.gz'))
    seq=(read(work,panel,READER,SPEAKER) if panel==TRAIN[0] else raw_frames(work,*source))
    parts=[]
    counts=Counter()
    days={'train':set(),'validation':set()}
    start=time.monotonic()
    with out.with_suffix('.part').open('wb') as f:
        for i,(z,views,role,(p,c)) in enumerate(zip(ref,observed,groups,seq,strict=True)):
            if role!='train' and panel!=TRAIN[0]:
                continue
            if 'day' in z:
                days[role].add(z['day'])
            target=letters(z['expected'])
            drafts=[letters(v) for v in views]
            maps=[align(target,t)[1] for t in drafts]
            track=Track(alpha,p)
            track.simultaneous=c
            for j,text in enumerate(views):
                if j and (role!='train' or drafts[j] in drafts[:j]):
                    continue
                found=intervals(track,text,round(1000*z['seconds']))
                if found is None or found[0]!=drafts[j]:
                    continue
                x,times,first=found
                other=[u for u in range(3) if u!=j]
                features=secondary(track,x,times,replace(first,track,x),[views[u] for u in other])
                y=labels(target,x,[maps[u] for u in other])
                values=np.column_stack((features,y)).astype('<f2')
                assert values.shape==(len(x)+1,88) and np.isfinite(values).all()
                f.write(values.tobytes())
                parts.append([len(values),role,i,j,z['sha256']])
                counts.update({role:1,role+'/any':int(y[:,0].sum()),role+'/gap':int(y[:,1].sum()),
                               role+'/recalled':int(y[:,3].sum()),role+'/spots':len(y)})
            if i%1000==0:
                print(panel,i,len(parts),round(time.monotonic()-start,1),flush=True)
    out.with_suffix('.part').replace(out)
    save(meta,dict(key=proof,hash=digest(out),records=parts,counts=dict(counts),
                   days={k:sorted(v)for k,v in days.items()}))
    print(panel,dict(counts),round(time.monotonic()-start,2),flush=True)


def assemble(work,parent,labels):
    panels=tuple(labels)
    assert len(set(panels))==len(panels) and panels[0]==TRAIN[0] and set(panels)<=set(TRAIN)
    root=work/'pathfit'/('-'.join(panels))/'junction'
    root.mkdir(exist_ok=True,parents=True)
    file=root/'data.fp16'
    desc=root/'data.json'
    used={'train':set(),'validation':set()}
    days={k:set() for k in used}
    counts=Counter()
    parts=[]
    inputs={}
    def sources():
        for name in panels:
            _,ref,observed,groups,proof=material(work,parent,name)
            f=work/'paths'/(name+'.fp16')
            m=f.with_suffix('.json')
            obj=load(m)
            assert proof==obj['key'] and digest(f)==obj['hash']
            assert f.stat().st_size==sum(a[0]for a in obj['records'])*176
            inputs[name]=dict(meta=digest(m),raw=obj['hash'])
            excluded=used['train']|used['validation']
            for n,role,i,j,h in obj['records']:
                assert ref[i]['sha256']==h and role==groups[i]
                assert len(letters(observed[i][j]))+1==n
                assert role=='train' or j==0 and name==TRAIN[0]
                assert h not in excluded
            for n,role,i,j,h in obj['records']:
                used[role].add(h)
            for role in days:
                days[role].update(obj['days'][role])
            counts.update(obj['counts'])
            parts.extend(obj['records'])
            yield f
    # Scan each input once, even on validation-only replays.
    files=list(sources())
    assert used['train'] and used['validation'] and not used['train']&used['validation']
    assert not days['train']&days['validation']
    if not desc.exists():
        with file.with_suffix('.part').open('wb') as target:
            for f in files:
                with f.open('rb') as src:
                    shutil.copyfileobj(src,target)
        file.with_suffix('.part').replace(file)
    metadata=dict(records=parts,counts=dict(counts),sources=inputs,hash=digest(file),
                  days={k:sorted(v)for k,v in days.items()})
    if desc.exists():
        assert load(desc)==metadata
    else:
        save(desc,metadata)
    print(root.parent,dict(counts),flush=True)
    return root.parent


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('panels',choices=TRAIN,nargs='+')
    p.add_argument('--join',action='store_true')
    a=p.parse_args()
    if a.join:
        assemble(a.work,a.parent,a.panels)
    else:
        for panel in a.panels:
            build(a.work,a.parent,panel)

