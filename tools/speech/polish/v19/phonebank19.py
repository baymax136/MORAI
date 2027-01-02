"""Create a train-only acoustic bank from the existing, fixed Qwen taps.

The q8 intermediate is solely for reusing the locally verified recordings
during training. Exported parameters and live inference do not use it.
"""
from collections import Counter
from pathlib import Path
import numpy as np
import torch,sys,time
from field19 import load,save,digest,fingerprint,h
from earlyvoice19 import EARLY,check
from pathdata19 import TRAIN,material
from turnaudit19 import panels
from ctc19 import units,inventory,labels
from phonetic13 import Index

VOCAB=1280
COLS=len(EARLY)*1024


def layout(w,parent):
    words=Counter()
    idx=Index(parent/'model/readings.gz')
    phones=inventory(idx)
    evidence={}
    records={}
    blocked=panels(w,parent)
    for key in ('speech19','aishelltrain','extension/conference19'):
        blocked.pop(key)
    held=set()
    dev=set()
    for k in TRAIN:
        _,lst,reads,groups,proof=material(w,parent,k)
        evidence[k]=proof
        records[k]=lst,reads,groups
        for z,group in zip(lst,groups,strict=True):
            if group=='validation':
                held.add(h(z['expected']))
                if 'day' in z:dev.add(z['day'])
    coverage={g:dict(text=set(),pcm=set(),days=set()) for g in ('train','validation')}
    classes=Counter()
    for k,(lst,reads,groups) in records.items():
        for z,group,versions in zip(lst,groups,reads,strict=True):
            t=z['expected']
            if group=='train' and h(t)in held:
                classes['excluded']+=1
                continue
            v=coverage[group]
            assert z['sha256'] not in v['pcm']
            v['pcm'].add(z['sha256'])
            v['text'].add(h(t))
            if z.get('day')is not None:v['days'].add(z['day'])
            if group=='train':
                words.update(c for c in units(t) if len(c)==1 and c in phones)
    for key in ('pcm','days','text'):
        assert not coverage['train'][key]&coverage['validation'][key]
    overlap={k:len(v&coverage['train']['text'])for k,v in blocked.items()}
    assert sum(overlap.values())==0
    symbols=''.join(a for a,_ in sorted(words.items(),key=lambda z:(-z[1],z[0]))[:VOCAB-2])
    assert all('一'<=z<='鿿'for z in symbols)and len(set(symbols))==VOCAB-2
    vocab={c:i for i,c in enumerate(symbols,2)}
    splits={g:[]for g in coverage}
    loc=0
    info={}
    for name,(lst,reads,groups) in records.items():
        rows,lens,file,sha=check(w,name)
        assert lst==rows
        info[name]=dict(hash=sha,count=len(rows),frames=sum(lens))
        for z,gs,views,m in zip(rows,groups,reads,lens,strict=True):
            offset=loc
            loc+=m
            text=z['expected']
            if gs=='train' and h(text) in held:continue
            seq=labels(text,phones)
            glyphs=[vocab.get(c,1)for c in units(text)]
            assert len(seq)==len(glyphs)
            if 0 in seq or not seq or max(len(seq)+sum(a==b for a,b in zip(s,s[1:]))for s in (seq,glyphs))>m:
                classes['unsupported']+=1
                continue
            # The native first draft is used only to stratify accuracy.
            # It is never submitted to the model as an input or target.
            heard=labels(views[0],phones)
            dropped=[]
            if heard!=seq:
                from score17 import align
                _,path,_=align(tuple(seq),tuple(heard))
                dropped=[i for i,v in enumerate(path)if v==-1]
            classes[gs+'/'+name]+=1
            classes[gs+'/unheard']+=len(dropped)
            classes[gs+'/units']+=len(seq)
            splits[gs].append([name,offset,m,seq,glyphs,dropped])
    membership={k:{j:fingerprint(sorted(a))for j,a in v.items()}for k,v in coverage.items()}
    provenance=dict(training=evidence,registry=membership,features=info,folds=fingerprint(splits),counts=classes,
                    intersections=overlap,blocked={k:fingerprint(sorted(v))for k,v in blocked.items()},
                    total=loc,symbols=fingerprint(symbols),layers=EARLY,
                    code={k:digest(Path(__file__).with_name(k+'.py'))for k in
                          ('earlyvoice19','pathdata19','phonebank19','ctc19','turnaudit19','choicedata19')})
    return splits,symbols,provenance


def make(w,parent,out):
    from earlyvoice19 import folder
    if out.exists():raise FileExistsError(out)
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.1)
    begin=time.monotonic()
    splits,symbols,proof=layout(w,parent)
    print('labels',proof['counts'],'overlap',sum(proof['intersections'].values()),flush=True)
    out.mkdir()
    save(out/'labels.json',dict(splits=splits,symbols=symbols))
    paths=[out/'layers.q8',out/'gains.f16']
    with paths[0].open('xb')as bits, paths[1].open('xb')as gains:
        for name in TRAIN:
            raw=np.memmap(folder(w,name),mode='r',dtype='<f2').reshape(-1,len(EARLY),1024)
            assert len(raw)==proof['features'][name]['frames']
            for i in range(0,len(raw),8192):
                x=torch.tensor(raw[i:i+8192],device='cuda').float()
                scale=(x.abs().amax(2,keepdim=True)/127).clamp_min(1.e-6).half()
                q=(x/scale).round().clamp_(-127,127).to(torch.int8)
                assert torch.isfinite(scale).all()
                q.cpu().numpy().tofile(bits)
                scale.cpu().numpy().tofile(gains)
            print(name,round(time.monotonic()-begin,2),flush=True)
    files={p.name:digest(p)for p in paths+[out/'labels.json']}
    assert paths[0].stat().st_size==proof['total']*COLS and paths[1].stat().st_size==proof['total']*len(EARLY)*2
    save(out/'index.json',dict(proof=proof,files=files))
    print('finished',round(time.monotonic()-begin,2),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    work,parent,out=map(Path,sys.argv[1:])
    make(work,parent,out)

