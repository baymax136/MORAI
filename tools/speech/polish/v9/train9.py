"""Continue the 0.8 pointer generator. Reuse the optimizer's batching and metrics."""
import argparse
from collections import defaultdict
import json
import math
from pathlib import Path
import random
import time
from safetensors.torch import save_file
import torch
from torch.nn import functional as F
from fit import batches,measure,pack,sha
from practice9 import dataset,SEED
from clause6 import aligned
from train import BASE,fetch

from finetune import restore
PARENT='9db048ecbbf93d27e67fa03540545626c20d84e68c156e1bb10118e894727575'


def fit(work,parent,audio):
    start=time.monotonic()
    torch.set_num_threads(4)
    torch.set_float32_matmul_precision('high')
    seed=SEED+int(audio)
    rng=random.Random(seed)
    torch.manual_seed(seed)
    fetch(work/'mt5',False,True)
    stage='audio' if audio else 'language'
    source=work/'language.safetensors' if audio else parent/'MORAI-Polish-0.8.safetensors'
    signature=sha(source)
    if signature!=(json.loads((work/'language.json').read_text('utf8'))['sha256'] if audio else PARENT):
        raise ValueError('Unexpected parent')
    dev,rows,chars,registry=dataset(work,parent,audio)
    (work/(stage+'-hashes.json')).write_text(json.dumps(registry),'utf8')
    net=restore(source,len(chars)).cuda()
    data=pack(rows)
    valid=pack(dev)
    batch,epochs=96,2 if audio else 4
    meta=dict(version='0.9',stage=stage,torch=torch.__version__,device=torch.cuda.get_device_name(),seed=seed,
              batch=batch,base='google/mt5-small@'+BASE,parent=signature,train=len(rows),dev=len(dev),epochs=epochs,
              parameters=sum(x.numel() for x in net.parameters()),tuned=sum(x.numel() for x in net.parameters() if x.requires_grad),
              actions=len(chars),trace=[])
    if audio:
        meta['aligned']={p:len(aligned(work,p)) for p in ('train','dev')}
    print(stage,len(rows),len(dev),meta['device'],meta['tuned'],flush=True)
    parameters=defaultdict(list)
    for k,t in net.named_parameters():
        if t.requires_grad:
            block=k.split('.')[1]
            parameters[k.split('.')[0] if block in ('bias','layers','final','boundary') else 'heads'].append(t)
    rates=dict(encoder=6e-6,decoder=1.55e-5,heads=.000080)
    opt=torch.optim.AdamW([dict(params=v,rate=rates[k]*(.48 if audio else 1.)) for k,v in parameters.items()],
                          fused=True,weight_decay=.004,betas=(.9,.98))
    weights=torch.tensor([1.,1.55,3.2],device='cuda')
    steps=sum(math.ceil(len(v)/batch) for v in data[1].values())
    peak=-1
    for epoch in range(epochs+1):
        if epoch:
            net.train()
            total=torch.zeros((),device='cuda')
            for i,(x,h,r,z,y) in enumerate(batches(data,batch,rng)):
                step=(epoch-1)*steps+i+1
                for g in opt.param_groups:
                    g['lr']=g['rate']*min(1,step/20)*(.15+.85*math.cos(math.pi*.5*step/(steps*epochs)))
                opt.zero_grad(set_to_none=True)
                with torch.autocast('cuda',dtype=torch.bfloat16):
                    pred,aux=net(x,h,r)
                    loss=F.cross_entropy(pred.flatten(0,1),z.flatten())
                    loss+=.52*F.cross_entropy(aux.flatten(0,1),y.flatten(),weight=weights)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
                opt.step()
                total+=loss.detach()
        row=measure(net,valid,batch)
        row.update(epoch=epoch,loss=float(total)/steps if epoch else None,seconds=round(time.monotonic()-start,2))
        print(stage,row,flush=True)
        meta['trace'].append(row)
        if epoch and row['score']>peak:
            peak=row['score']
            file=work/(stage+'.safetensors')
            save_file({k:t.detach().cpu().contiguous() for k,t in net.state_dict().items()},str(file))
            meta.update(selected=epoch,sha256=sha(file))
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        (work/(stage+'.json')).write_text(json.dumps(meta,indent=2),'utf8')


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('--audio',action='store_true')
    a=p.parse_args()
    fit(a.work,a.parent,a.audio)
