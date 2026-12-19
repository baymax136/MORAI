"""Continue the 1.2 pointer generator. Reuse the optimizer's batching and metrics."""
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
from practice13 import prepare,SEED
from train import BASE,fetch

from finetune import restore
PARENT='2056454de70cd09cedb87584427727ac72689fac6779f860b18f348113d96ef7'


def fit(work,parent,adapt):
    start=time.monotonic()
    torch.set_num_threads(4)
    torch.set_float32_matmul_precision('high')
    seed=SEED
    rng=random.Random(seed)
    torch.manual_seed(seed)
    fetch(work/'mt5',False,True)
    stage='context' if adapt else 'phonetic'
    signature=sha(parent/'MORAI-Polish-1.2.safetensors')
    if signature!=PARENT:
        raise ValueError('Unexpected parent')
    source=parent/'MORAI-Polish-1.2.safetensors'
    if adapt:
        source=work/'phonetic.safetensors'
        signature=sha(source)
        if signature!=json.loads((work/'phonetic.json').read_text('utf8'))['sha256']:
            raise ValueError('Unexpected stage')
    dev,rows,chars,registry,source_info=prepare(work,parent,adapt)
    (work/(stage+'-hashes.json')).write_text(json.dumps(registry),'utf8')
    net=restore(source,len(chars)).cuda()
    data=pack(rows)
    valid=pack(dev)
    batch,epochs=96,3 if adapt else 5
    meta=dict(version='1.3',stage=stage,torch=torch.__version__,device=torch.cuda.get_device_name(),seed=seed,
              batch=batch,base='google/mt5-small@'+BASE,parent=signature,train=len(rows),dev=len(dev),epochs=epochs,
              parameters=sum(x.numel() for x in net.parameters()),tuned=sum(x.numel() for x in net.parameters() if x.requires_grad),
              actions=len(chars),trace=[])
    meta['natural']=source_info
    print(source_info,flush=True)
    print(stage,len(rows),len(dev),meta['device'],meta['tuned'],flush=True)
    parameters=defaultdict(list)
    for k,t in net.named_parameters():
        if t.requires_grad:
            if k=='encoder.echo.weight':
                parameters['cues'].append(t)
                continue
            block=k.split('.')[1]
            parameters[k.split('.')[0] if block in ('bias','layers','final','boundary') else 'heads'].append(t)
    rates=dict(encoder=1.9e-5,decoder=2.4e-5,heads=.0001,cues=.0012)
    opt=torch.optim.AdamW([dict(params=v,rate=rates[k]*(.65 if adapt else 1)) for k,v in parameters.items()],
                          fused=True,weight_decay=.004,betas=(.9,.98))
    weights=torch.tensor([1.,1.5,2.5],device='cuda')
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
                    # Only candidate verification views have an appended proposal
                    # after this delimiting colon. Give these sparse spans their
                    # own loss, including the rejected proposals.
                    from codec import MARKS
                    view=((x[:,1,:-1]==MARKS.index('：'))&(x[:,3,1:]==7)).any(1)
                    focus_mask=(view[:,None]&((x[:,3]==3)|(x[:,3]==2))).float()
                    token_loss=F.cross_entropy(aux.transpose(1,2),y,reduction='none')
                    loss+=.6*(token_loss*focus_mask).sum()/focus_mask.sum().clamp_min(1)
                    pointer=F.cross_entropy(pred[:,0],z[:,0],reduction='none')
                    loss+=.25*(pointer*view).sum()/view.sum().clamp_min(1)
                    # Matched tokens on both sides of a repair have opposite labels.
                    # Train the edit likelihood to rank the unfinished one higher.
                    token=x[:,0]
                    eq=token[:,:,None]==token[:,None,:]
                    pair=eq&(y[:,:,None]==1)&(y[:,None,:]==0)
                    rank=(aux[...,1]-aux[...,0]).float()
                    dif=rank[:,:,None]-rank[:,None,:]
                    loss+=.085*(F.softplus(1.8-dif)*pair).sum()/pair.sum().clamp_min(1)
                    # Avoid accepting a repair on the unchanged half of a contrast.
                    clean=(y==2).sum(1)==0
                    mine=(aux[...,2]-aux[...,0]).float().masked_fill(y!=0,-30).amax(1)
                    loss+=.035*(F.softplus(mine+1.5)*clean).sum()/clean.sum().clamp_min(1)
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
    p.add_argument('--context',action='store_true')
    a=p.parse_args()
    fit(a.work,a.parent,a.context)
