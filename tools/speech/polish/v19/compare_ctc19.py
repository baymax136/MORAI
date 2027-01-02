"""Fixed held speakers/utterances. Compare the shipped fp16 coefficients on both conditions."""
from pathlib import Path
import gc,sys
import torch
from safetensors.torch import load_file
from train_ctc19 import datasets,validate,Reader
from field19 import load,save,digest


def compare(work,parent,versions):
    torch.set_num_threads(3)
    out={}
    config=load(work/versions[0]/'train.json')
    for condition in ('clean','rooms'):
        root=work if condition=='clean' else work/'rooms'
        train,valid,_,taps,registry=datasets(root,parent,config['sources'],config['hold'])
        del train
        for name in versions:
            src=work/name
            spec=load(src/'train.json')
            assert all(spec[k]==config[k] for k in ('levels','config','hold','sources'))
            assert load(src/'registry.json')==registry
            assert digest(src/'reader.safetensors')==spec['weights']
            net=Reader(**spec['config']).cuda()
            net.load_state_dict(load_file(src/'reader.safetensors'))
            z=validate(net,valid)
            out.setdefault(name,dict(checkpoint=spec['weights']))[condition]=z
            print(name,condition,z,flush=True)
            del net
        del valid
        gc.collect()
    save(work/'ctc-comparison.json',out)


if __name__=='__main__':
    assert __debug__
    compare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:])
