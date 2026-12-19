"""Calibrate CTC silence odds on the four training validation sets.

No extra decoder parameter is shipped. This changes the existing fp16 bias,
then measures the exact full forward path again. The original candidate is
always available and the zero offset is a real comparison point.
"""
from pathlib import Path
import argparse,math,time
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from train_ctc19 import Reader
from margin19 import load_sets,report,utility
from field19 import load,digest,save


def admissible(metrics,base):
    for key,m in metrics.items():
        if m['edits']>base[key]['edits'] or m['insertions']>base[key]['insertions']:
            return False
    # Check for a blanket suppression of speech, including short spans.
    return (sum(z['missing'] for z in metrics.values())<=sum(z['missing'] for z in base.values()) and
            sum(z['deletions'] for z in metrics.values())<=sum(z['deletions'] for z in base.values()))


def calibrate(args):
    t=time.monotonic()
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=True
    training,valid,config,_,registry=load_sets(args.work,args.parent)
    del training
    for tag in valid:
        valid[tag]=[(np.array(a,copy=True),v,s) for a,v,s in valid[tag]]
    model=Reader(**config['config']).cuda().eval()
    history=[]
    best=math.inf
    dest=args.work/args.name
    dest.mkdir(exist_ok=True)
    assert not (dest/'train.json').exists()
    assert all(0<f<=1 for f in args.fractions)
    for token in [args.baseline,*args.checkpoints]:
        name,_,mode=token.partition('@')
        assert mode in ('','last','best') and (name!=args.baseline or token==args.baseline)
        root=args.work/name
        spec=load(root/'train.json')
        index=load(root/'registry.json')
        assert digest(root/'registry.json')==spec['registry']
        assert index['validation']==registry['validation'] and not set(index['validation'])&set(index['train'])
        assert spec['config']==config['config'] and spec['levels']==config['levels']
        weight='final' if mode=='last' or (not mode and spec.get('final') and not spec['selected']) else 'weights'
        path=root/('final.safetensors' if weight=='final' else 'reader.safetensors')
        assert spec[weight]==digest(path)
        theta=load_file(path)
        first=not history
        if first:
            fixed=theta
            seed=spec[weight]
        # Retain the initial calibration point, even for a constrained sweep.
        for fraction,delta in ([(1.,0.)] if first else
                               [(f,b) for f in args.fractions for b in args.offsets]):
            parameters=(dict(theta) if fraction==1 else
                        {k:torch.lerp(fixed[k].float(),v.float(),fraction).half().contiguous()
                         for k,v in theta.items()})
            original=parameters['classify.bias']
            bias=original.float().clone()
            bias[0]+=delta
            parameters['classify.bias']=bias.half().contiguous()
            model.load_state_dict(parameters)
            sample={tag:report(model,pool) for tag,pool in valid.items()}
            if not history:
                baseline=sample
            score=utility(sample,baseline)
            allowed=admissible(sample,baseline)
            if allowed and score<best:
                chosen=len(history)
                best=score
                save_file(parameters,dest/'reader.safetensors')
                save(dest/'registry.json',index)
                selected=spec
            rec=dict(branch=token,shift=delta,base=seed,proportion=fraction,initial=spec[weight],allowed=allowed,score=score,**sample)
            print(token,fraction,delta,[(v['edits'],v['insertions'],v['missing']) for v in sample.values()],
                  round(score,6),allowed,chosen,round(time.monotonic()-t,1),flush=True)
            history.append(rec)
            save(dest/'sweep.json',history)
    model.load_state_dict(load_file(dest/'reader.safetensors'))
    replay={tag:report(model,pool) for tag,pool in valid.items()}
    assert all(replay[k]==history[chosen][k] for k in valid)
    save(dest/'train.json',dict(config=selected['config'],levels=selected['levels'],selected=chosen,
         device=torch.cuda.get_device_name(),torch=torch.__version__,weights=digest(dest/'reader.safetensors'),
         registry=digest(dest/'registry.json'),parameters=selected['parameters'],initial=history[chosen]['initial'],
         hold=selected['hold'],split=selected['split'],sources=selected['sources'],history=history,
         seconds=round(time.monotonic()-t,3)))
    print('selected',chosen,history[chosen]['branch'],history[chosen]['shift'])


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('checkpoints',nargs='+')
    p.add_argument('--baseline',default='clean6')
    p.add_argument('--fractions',type=float,nargs='+',default=[1.])
    p.add_argument('--offsets',type=float,nargs='+',default=[0.,.08,.16,.24,.32,.4,.5,.6])
    calibrate(p.parse_args())
