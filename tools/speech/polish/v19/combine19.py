"""Audio checkpoint interpolation. Assess complete fp16 parameter sets without labels from evaluation."""
from pathlib import Path
import argparse,time,torch
from safetensors.torch import load_file,save_file
from field19 import load,digest,save
from margin19 import load_sets,report,utility
from train_ctc19 import Reader


def compare(work,parent,folder,tail):
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=True
    start=time.perf_counter()
    train,valid,cfg,counts,registry=load_sets(work,parent)
    del train
    old=work/'dual5'
    source=work/tail
    new=load(source/'train.json')
    assert cfg['weights']==digest(old/'reader.safetensors')
    assert new['weights']==digest(source/'reader.safetensors')
    assert load(source/'registry.json')==registry
    a,b=[load_file(path/'reader.safetensors') for path in (old,source)]
    model=Reader(**cfg['config']).cuda().eval()
    assert a.keys()==b.keys()
    history=[]
    best=float('inf')
    for ratio in range(0,101,5):
        params={k:torch.lerp(a[k].float(),b[k].float(),ratio*.01).half().contiguous() for k in a}
        model.load_state_dict(params)
        results={k:report(model,pool) for k,pool in valid.items()}
        if ratio==0:
            original=results
        # A lower phone error on noisy speech must not come at the cost
        # of worse recognition of clean speech or simulated rooms.
        eligible=all(r['edits']<=original[k]['edits'] for k,r in results.items())
        allowed=all(r['insertions']<=original[k]['insertions']+max(1,.02*original[k]['insertions'])
                    for k,r in results.items())
        objective=utility(results,original)
        history.append(dict(ratio=ratio,score=objective,eligible=eligible,allowed=allowed,**results))
        if eligible and allowed and objective<best:
            selected=ratio
            weights=params
            best=objective
        print(ratio,*[(z['edits'],z['spans'],z['insertions']) for z in results.values()],
              round(objective,6),selected,round(time.perf_counter()-start,1),flush=True)
    out=work/folder
    assert out.resolve() not in (old.resolve(),source.resolve()) and not (out/'train.json').exists()
    out.mkdir(exist_ok=True)
    save_file(weights,out/'reader.safetensors')
    save(out/'registry.json',registry)
    save(out/'train.json',dict(config=cfg['config'],levels=cfg['levels'],device=torch.cuda.get_device_name(),
         selected=selected,sources=cfg['sources'],split=counts,hold=cfg['hold'],torch=torch.__version__,
         registry=digest(out/'registry.json'),initial=cfg['weights'],adapted=new['weights'],tail=tail,
         weights=digest(out/'reader.safetensors'),parameters=cfg['parameters'],history=history,
         seconds=round(time.perf_counter()-start,3)))
    print('selected',selected,flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('--tail',default='dual6')
    args=p.parse_args()
    compare(args.work,args.parent,args.name,args.tail)

