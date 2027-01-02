"""Export dynamic-shape CPU inference, check arithmetic and check the artifact budget."""
from pathlib import Path
import hashlib
import json
import argparse
import shutil
import numpy as np
import torch
import onnxruntime as ort
from safetensors.torch import load_file
from fit import make,sha

FAST = {'morai-polish.onnx':'bf917832b7efb0084725b7983cc1c929ad77e2f48991f2280c04b68aec4f7d4a',
        'morai-anchor.onnx':'d73328fcc1231e2e874fe39e6110a27110ab2c3047dd6252eadb840c764cc7e2'}


def check(module,path,values,ins,outs,axes):
    torch.onnx.export(module,values,path,opset_version=18,input_names=ins,output_names=outs,
                      dynamic_axes=axes,dynamo=False)
    options=ort.SessionOptions()
    options.intra_op_num_threads=4
    options.inter_op_num_threads=1
    runtime=ort.InferenceSession(str(path),options,providers=['CPUExecutionProvider'])
    diff=[]
    for subset in (False,True):
        t=values
        if subset:
            if len(values)==1:
                t=(values[0][:1,:,:13],)
            else:
                t=tuple(v[:1,:13] if i<2 else v[:1,:1] for i,v in enumerate(values))
        refs=module(*t)
        preds=runtime.run(None,dict(zip(ins,[v.numpy() for v in t])))
        for expected,out in zip(refs if isinstance(refs,tuple) else [refs],preds,strict=True):
            diff.append(float(np.abs(expected.numpy()-out).max()))
    if not np.isfinite(diff).all() or max(diff)>.03:
        raise RuntimeError(str(diff))
    return max(diff)


@torch.no_grad()
def run(work,parent,folder,stage):
    torch.set_num_threads(4)
    torch.manual_seed(482)
    folder.mkdir(parents=True,exist_ok=True)
    vocab=json.loads((work/'tokens.json').read_text('utf8'))
    meta=json.loads((work/(stage+'.json')).read_text('utf8'))
    file=work/(stage+'.safetensors')
    if sha(file)!=meta['sha256']:
        raise ValueError('Wrong generator')
    model=make(work,parent,len(vocab))
    model.load_state_dict(load_file(file),strict=True)
    model.eval()
    for name,digest in FAST.items():
        if sha(parent/'model'/name)!=digest:
            raise ValueError('Expected 0.6 fast path')
    for f in parent.joinpath('model').iterdir():
        if f.name in FAST or f.name=='vocab.json' or f.suffix=='.py' and f.name!='qa.py':
            shutil.copyfile(f,folder/f.name)
    for name in ['cadence.py','engine.py']:
        source=Path(__file__).with_name(name)
        if source.exists():
            shutil.copyfile(source,folder/name)
    x=torch.zeros((2,4,21),dtype=torch.long)
    x[:,0]=torch.randint(2,7100,(2,21))
    x[:,1:]=torch.randint(0,6,(2,3,21))
    memory,mask,_=model.encoder(x)
    hist=torch.tensor([[0,len(vocab)+2,len(vocab)+5,14]]*2)
    roles=torch.tensor([[0,1,2,0]]*2)
    edge={0:'batch',1:'source'}
    steps={0:'batch',1:'prefix'}
    enc=check(model.encoder,folder/'listen.onnx',(x,),['features'],['memory','mask','support'],
              dict(features={0:'batch',2:'source'},memory=edge,mask=edge,support=edge))
    dec=check(model.decoder,folder/'generate.onnx',(memory,mask,hist,roles),
              ['memory','mask','history','roles'],['scores'],
              dict(memory=edge,mask=edge,history=steps,roles=steps,scores={**steps,2:'vocabulary'}))
    graphs=[*FAST.keys(),'listen.onnx','generate.onnx']
    sizes={name:(folder/name).stat().st_size for name in graphs}
    size=sum(sizes.values())
    if not 200000000<=size<=500000000:
        raise RuntimeError('Model budget violated')
    paths=graphs+['vocab.json']
    cfg=dict(version='0.7',fast='0.6',stage=stage,tokens=vocab,checkpoint=meta['sha256'],
             bytes=size,sizes=sizes,exportError=[enc,dec],files={k:sha(folder/k) for k in paths})
    (folder/'generator.json').write_text(json.dumps(cfg,ensure_ascii=False,indent=2),'utf8')
    print('export',stage,size,sizes,enc,dec,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','parent','folder'):
        p.add_argument(k,type=Path)
    p.add_argument('--stage',choices=('language','audio'),default='audio')
    a=p.parse_args()
    run(a.work,a.parent,a.folder,a.stage)
