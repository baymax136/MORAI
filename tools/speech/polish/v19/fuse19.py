"""Evaluate weight interpolation on the two successive validation splits, not test recordings."""
from pathlib import Path
import sys,torch
from safetensors.torch import load_file,save_file
from field19 import digest,load,save
from fit19 import Head,epoch


def fuse(work,task='context',stage=None):
    assert task in ('context','revision')
    torch.set_num_threads(3)
    if stage=='linked':
        assert task=='context'
        base,tail=work/'blend',work/'linked/match3'
    elif stage=='prosody':
        assert task=='revision'
        base,tail=work/'blendrev',work/'round7/rev7'
    elif stage=='continued':
        assert task=='revision'
        base,tail=work/'blendrev',work/'round6/rev6'
    elif task=='context':
        base,tail=work/'match1',work/'long/match2'
    else:
        base,tail=work/'round4/rev4',work/'round5/rev5'
    old,new=[load(z/'train.json') for z in (base,tail)]
    assert new['initial']==old['weights'] and new['kind']==old['kind']==task
    a,b=[load_file(str(z/'head.safetensors')) for z in (base,tail)]
    assert a.keys()==b.keys() and old['config']==new['config']
    validate=[]
    sources=[work/'round4',work/'round5',tail.parent] if stage in ('continued','prosody') else [base.parent,tail.parent]
    if stage=='linked':
        sources=[work,work/'long',tail.parent]
    for src in sources:
        directory=src/f'text-{task}/embeddings'
        entries=load(directory/'index.json')
        assert entries['source']==digest(src/f'text-{task}/examples.json')
        for row in entries['valid']:
            assert digest(directory/row['path'])==row['sha']
        validate.append((directory,entries['valid']))
    head=Head(new['config']).cuda()
    history=[]
    for ratio in range(0,101,10):
        p=ratio*.01
        weights={k:torch.lerp(a[k].float(),b[k].float(),p).half().contiguous() for k in a}
        head.load_state_dict(weights)
        metrics=[epoch(head,path,items,new['batch']) for path,items in validate]
        score=sum(m['loss']-.45*m['editExact']+3.*m['altered']/m['clean'] for m in metrics)
        if not history or score<min(r['objective'] for r in history):
            selected=ratio
            best=weights
        history.append(dict(ratio=ratio,panels=metrics,objective=score))
        print(ratio,[q['exact'] for q in metrics],[q['altered'] for q in metrics],round(score,5),flush=True)
    dest=work/('linked3' if stage=='linked' else 'blended7' if stage=='prosody' else 'blended6' if stage=='continued' else 'blend' if task=='context' else 'blendrev')
    dest.mkdir(exist_ok=True)
    save_file(best,dest/'head.safetensors')
    save(dest/'train.json',dict(kind=task,parameters=new['parameters'],config=new['config'],
         sources=[old['weights'],new['weights']],weights=digest(dest/'head.safetensors'),
         selected=selected,history=history))
    print('selected',selected,flush=True)


if __name__=='__main__':
    assert __debug__
    fuse(Path(sys.argv[1]),*sys.argv[2:])
