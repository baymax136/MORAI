"""Attach supervision to independently proposed inserts on training recordings."""
from pathlib import Path
from collections import Counter
import numpy as np
import time,argparse
from field19 import digest,save,load,letters
from score17 import align
from timebank19 import TRAIN,examples,sources
from timechoice19 import rows

LABELS=('strict','multi','head','whole','sound','sub','solo')


def gaps(ref,x):
    dist,path,extra=align(ref,x)
    changes={}
    pos=loc=0
    while pos<len(path):
        loc+=extra[pos]
        if path[pos]==-1:
            end=pos+1
            while end<len(path) and path[end]==-1 and not extra[end]:
                end+=1
            clear=not (-2 in path[max(0,pos-2):end+2] or any(extra[max(0,pos-1):end+2]))
            changes[loc]=(ref[pos:end],clear)
            pos=end
        else:
            assert path[pos]==-2 or path[pos]==loc
            if path[pos]==-2:changes.setdefault(loc,('',False))
            loc+=1
            pos+=1
    return changes


def targets(tr,ref,x,candidates):
    change=gaps(ref,x)
    out=np.zeros((len(candidates),len(LABELS)),'f')
    for i,c in enumerate(candidates):
        z=change.get(c.pos)
        if not z:continue
        t,clear=z
        if not t:
            out[i,5]=1.
            continue
        word=c.word
        correct=t==word
        first=t.startswith(word)or word.startswith(t)
        same=tr.alphabet.phones(t)==tr.alphabet.phones(word)
        out[i]=[correct,correct and c.multi,first,correct and clear,same,0,correct and not c.multi]
    return out


def files(work,key):
    bank=work/'token-clocks'/(key+'-choices.fp16')
    return bank,bank.with_suffix('.json')


def expected(work,parent,key):
    cfg=sources(work,parent,key)
    cfg.update(labels=list(LABELS),pairing=[digest(Path(__file__).with_name(k+'.py')) for k in ('timechoice19','timedata19')])
    return cfg


def run(work,parent,key):
    bank,meta=files(work,key)
    cfg=expected(work,parent,key)
    if bank.exists() and meta.exists():
        old=load(meta)
        assert old['config']==cfg and old['hash']==digest(bank)
        print('verified',key,flush=True)
        return
    records=[]
    start=time.monotonic()
    total=Counter()
    temp=bank.with_suffix('.partial')
    cols=None
    with temp.open('wb')as out:
        for j,(item,scene,ref,tr,ev) in enumerate(examples(work,parent,key)):
            options,feat=rows(scene,ev,tr)
            if not options:continue
            if cols is None:
                cols=feat.shape[1]
                print('begin',key,cols,flush=True)
            label=targets(tr,ref,scene.x,options)
            kind='synthetic' if item.view<0 else 'alt' if item.view>0 else item.phase
            total[kind]+=len(options)
            for k,n in zip(LABELS,label.sum(0)):
                total[kind+'/'+k]+=int(n)
            packed=np.column_stack([feat,label]).astype('<f2')
            assert np.isfinite(packed).all()and packed.shape==(len(options),cols+len(LABELS))
            out.write(packed.tobytes())
            records.append([item.phase,item.row,item.view,len(options)])
            if j%2000==0:
                print(key,j,sum(total[t]for t in ('synthetic','alt','validation','train')),round(time.monotonic()-start,2),flush=True)
    assert cols and sum(z[-1]for z in records)*2*(cols+len(LABELS))==temp.stat().st_size
    temp.replace(bank)
    save(meta,dict(config=cfg,counts=dict(total),features=cols,records=records,hash=digest(bank)))
    print('done',key,cols,dict(total),round(time.monotonic()-start,2),flush=True)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Validation required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('keys',choices=TRAIN,nargs='+')
    a=p.parse_args()
    for k in a.keys:
        run(a.work,a.parent,k)

