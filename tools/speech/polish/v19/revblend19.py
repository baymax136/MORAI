"""Evaluate one fp16 revision head at a time. Only validation shards enter selection."""
from pathlib import Path
import sys,torch
from safetensors.torch import save_file,load_file
from field19 import load,save,digest
from fit19 import Head,epoch

ROUNDS=('round4','round5','round7','round8')


def score(one):
    return one['loss']-.45*one['editExact']+4.0*one['altered']/one['clean']


def combine(work):
    torch.set_num_threads(3)
    folders=work/'blendrev',work/'round8/rev8'
    versions=[load(s/'train.json')for s in folders]
    old,new=versions
    assert old['weights']==new['initial'] and old['config']==new['config']
    assert new['epochs']==len(new['history']) and new['kind']==old['kind']=='revision'
    for folder,doc in zip(folders,versions):
        assert doc['weights']==digest(folder/'head.safetensors')
    a,b=[load_file(str(p/'head.safetensors')) for p in folders]
    assert a.keys()==b.keys()
    tests={}
    records={}
    for label in ROUNDS:
        folder=work/label/'text-revision'
        cache=folder/'embeddings'
        spec=load(cache/'index.json')
        assert spec['source']==digest(folder/'examples.json')==load(folder/'manifest.json')['sha']
        for m in spec['valid']:
            assert digest(cache/m['path'])==m['sha']
        tests[label]=(cache,spec['valid'])
        records[label]=spec['source']
    model=Head(new['config']).cuda()
    trials=[]
    for ratio in range(0,101,10):
        weights={k:torch.lerp(a[k].float(),b[k].float(),ratio*.01).half().contiguous() for k in a}
        model.load_state_dict(weights)
        stats={label:epoch(model,path,files,new['batch']) for label,(path,files) in tests.items()}
        quality=sum(score(v) for v in stats.values())/len(stats)
        report=dict(ratio=ratio,panels=stats,objective=quality)
        if not trials or quality<min(obj['objective'] for obj in trials):
            selected=ratio
            best=weights
        trials.append(report)
        print(ratio,[(k,v['editExact'],v['altered']) for k,v in stats.items()],round(quality,6),flush=True)
    output=work/'revision8'
    output.mkdir(exist_ok=True)
    save_file(best,output/'head.safetensors')
    save(output/'train.json',dict(kind='revision',parameters=new['parameters'],config=new['config'],
        sources=[v['weights'] for v in versions],validation=records,selected=selected,
        weights=digest(output/'head.safetensors'),history=trials,selector=digest(Path(__file__))))
    print('selected',selected,flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    combine(Path(sys.argv[1]))
