"""Export dynamic-shape CPU inference, check arithmetic and check the artifact budget."""
from pathlib import Path
import json
import argparse
import shutil
import torch
from finetune import restore
from fit import sha

from convert import check, FAST


@torch.no_grad()
def run(work,parent,folder,stage):
    torch.set_num_threads(4)
    torch.manual_seed(482)
    folder.mkdir(parents=True,exist_ok=True)
    vocab=json.loads((parent/'model/generator.json').read_text('utf8'))['tokens']
    meta=json.loads((work/(stage+'.json')).read_text('utf8'))
    file=work/(stage+'.safetensors')
    if sha(file)!=meta['sha256']:
        raise ValueError('Wrong generator')
    model=restore(file,len(vocab)).eval()
    for name,digest in FAST.items():
        if sha(parent/'model'/name)!=digest:
            raise ValueError('Expected 0.6 fast path')
    for f in parent.joinpath('model').iterdir():
        if f.name in FAST or f.name=='vocab.json' or f.suffix=='.py' and f.name not in ('qa.py','verify.py','document12.py'):
            shutil.copyfile(f,folder/f.name)
    for name in ['bridge10.mjs','bridge9.mjs','bridge.mjs']:
        source=parent/'model'/name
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
    if not size==sum((parent/'model'/f).stat().st_size for f in graphs):
        raise RuntimeError('Model budget violated')
    shutil.copyfile(work/'runtime.gz',folder/'readings.gz')
    for name in ['jieba.LICENSE','pypinyin.LICENSE']:
        shutil.copyfile(parent/'model'/name,folder/name)
    shutil.copyfile(parent/'model'/'acoustics13.mjs',folder/'acoustics13.mjs')
    for name in ['senses14.py','select14.py','fourteenth.py','document14.py','acoustics14.mjs','verify.py','README.md','NOTICE.txt']:
        shutil.copyfile(Path(__file__).with_name(name),folder/name)
    paths=graphs+['vocab.json','readings.gz']
    cfg=dict(version='1.4',fast='0.6',stage='context',adaptation=stage,tokens=vocab,checkpoint=meta['sha256'],
             bytes=size,sizes=sizes,exportError=[enc,dec],files={k:sha(folder/k) for k in paths})
    (folder/'generator.json').write_text(json.dumps(cfg,ensure_ascii=False,indent=2),'utf8')
    print('export',stage,size,sizes,enc,dec,flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','parent','folder'):
        p.add_argument(k,type=Path)
    p.add_argument('--stage',choices=['meaning','paired'],default='meaning')
    a=p.parse_args()
    run(a.work,a.parent,a.folder,a.stage)
