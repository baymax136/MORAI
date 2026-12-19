"""Continue the 1.1 pointer generator. Reuse the optimizer's batching and metrics."""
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
from practice12 import dataset,SEED
from train import BASE,fetch

from finetune import restore
PARENT='77bb5877c49d2d31569dd8bfadd6ecf9478f99a4946f98087ab5d42971f4f647'


def fit(work,parent,audio,paired=False,focus=False,lexical=False):
    start=time.monotonic()
    torch.set_num_threads(4)
    torch.set_float32_matmul_precision('high')
    seed=SEED+int(audio)+int(paired)+int(focus)
    rng=random.Random(seed)
    torch.manual_seed(seed)
    fetch(work/'mt5',False,True)
    stage='lexical' if lexical else 'focus' if focus else 'context' if paired else 'audio' if audio else 'language'
    prior='focus' if lexical else 'context' if focus else 'audio' if paired else 'language'
    source=work/(prior+'.safetensors') if audio else parent/'MORAI-Polish-1.1.safetensors'
    signature=sha(source)
    if signature!=(json.loads((work/(prior+'.json')).read_text('utf8'))['sha256'] if audio else PARENT):
        raise ValueError('Unexpected parent')
    if paired:
        from calibrate12 import paired as calibrate
        dev,rows,chars,registry,source_info=calibrate(work,parent,lexical)
    else:
        dev,rows,chars,registry,source_info=dataset(work,parent,audio)
    (work/(stage+'-hashes.json')).write_text(json.dumps(registry),'utf8')
    net=restore(source,len(chars)).cuda()
    data=pack(rows)
    valid=pack(dev)
    batch,epochs=96,3 if focus else 4 if paired else 3 if audio else 4
    meta=dict(version='1.2',stage=stage,torch=torch.__version__,device=torch.cuda.get_device_name(),seed=seed,
              batch=batch,base='google/mt5-small@'+BASE,parent=signature,train=len(rows),dev=len(dev),epochs=epochs,
              parameters=sum(x.numel() for x in net.parameters()),tuned=sum(x.numel() for x in net.parameters() if x.requires_grad),
              actions=len(chars),trace=[])
    meta['natural']=source_info
    print(source_info,flush=True)
    print(stage,len(rows),len(dev),meta['device'],meta['tuned'],flush=True)
    parameters=defaultdict(list)
    for k,t in net.named_parameters():
        if t.requires_grad:
            if focus and k=='encoder.echo.weight':
                parameters['cues'].append(t)
                continue
            block=k.split('.')[1]
            parameters[k.split('.')[0] if block in ('bias','layers','final','boundary') else 'heads'].append(t)
    rates=dict(encoder=8e-6,decoder=1.7e-5,heads=.000075)
    if lexical:
        rates=dict(encoder=1.6e-5,decoder=2.7e-5,heads=.00011,cues=.001)
    elif focus:
        rates=dict(encoder=2.5e-5,decoder=3.1e-5,heads=.00012,cues=.0028)
    opt=torch.optim.AdamW([dict(params=v,rate=rates[k]*(.93 if paired else .63 if audio else 1.)) for k,v in parameters.items()],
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
                    if focus:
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
    p.add_argument('--audio',action='store_true')
    p.add_argument('--context',action='store_true')
    p.add_argument('--focus',action='store_true')
    p.add_argument('--lexical',action='store_true')
    a=p.parse_args()
    focus=a.focus or a.lexical
    fit(a.work,a.parent,a.audio or a.context or focus,a.context or focus,focus,a.lexical)
