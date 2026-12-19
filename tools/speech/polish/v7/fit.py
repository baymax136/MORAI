"""Two-stage supervised language and speech adaptation. All paths are explicit."""
from collections import defaultdict
from pathlib import Path
import argparse
import hashlib
import json
import math
import random
import time
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import load_file, save_file
from generator import Generator
from samples import sets, SEED
from train import fetch, BASE
from clause6 import aligned

PARENT='27c7e6f58b4c50b3773fd891d7ae28be13a93cfe1d022116be8cfbf879e626b7'


def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def make(work, parent, count):
    path = parent/'MORAI-Polish-0.6.safetensors'
    if sha(path)!=PARENT:
        raise ValueError('Invalid encoder checkpoint')
    fetch(work/'mt5',False)
    weights = torch.load(work/'mt5/pytorch_model.bin',map_location='cpu',weights_only=True)
    return Generator(load_file(path),weights,count)


def pack(rows):
    x = np.zeros((len(rows),4,112),np.int64)
    h = np.zeros((len(rows),3,20),np.int64)
    y = np.full((len(rows),112),-100,np.int64)
    h[:,2,:] = -100
    groups = defaultdict(list)
    for i,(feats,hist,role,tgt,aux) in enumerate(rows):
        n,t = len(aux),len(tgt)
        x[i,:,:n]=feats
        h[i,:,:t]=[hist,role,tgt]
        y[i,:n]=aux
        groups[(16*((n+15)//16),4*((t+3)//4))].append(i)
    return [torch.from_numpy(a).cuda() for a in (x,h,y)],groups


def batches(data,batch,rng=None):
    (X,H,Y),groups = data
    order = []
    for (n,t),ids in groups.items():
        if rng:
            rng.shuffle(ids)
        order.extend((n,t,ids[j:j+batch]) for j in range(0,len(ids),batch))
    if rng:
        rng.shuffle(order)
    for n,t,idx in order:
        h,r,z = H[idx,:,:t].unbind(1)
        yield X[idx,:,:n],h,r,z,Y[idx,:n]


@torch.no_grad()
def measure(net,data,batch):
    net.eval()
    vals = []
    for x,h,r,z,y in batches(data,batch):
        with torch.autocast('cuda',dtype=torch.bfloat16):
            out,aux = net(x,h,r)
        ok = ((out.argmax(-1)==z)|(z<0)).all(-1)
        change = z[:,0]!=0
        vals.append(torch.stack([ok,change],-1))
    ok,change = torch.cat(vals).float().unbind(-1)
    edits = float(ok[change.bool()].mean())
    clean = float(ok[~change.bool()].mean())
    return dict(editExact=edits,cleanExact=clean,exact=float(ok.mean()),score=edits+1.5*clean)


def train(work,parent,audio,epochs):
    start = time.monotonic()
    torch.set_num_threads(4)
    torch.set_float32_matmul_precision('high')
    seed = SEED+int(audio)
    torch.manual_seed(seed)
    rng = random.Random(seed)
    spec = json.loads((parent/'model/vocab.json').read_text('utf8'))
    dev,rows,chars,registry = sets(work,spec,audio)
    stage = 'audio' if audio else 'language'
    print('data',stage,len(rows),len(dev),len(chars),flush=True)
    net = make(work,parent,len(chars))
    language = work/'language.safetensors'
    if audio:
        net.load_state_dict(load_file(language),strict=True)
    net.cuda()
    data = pack(rows)
    valid = pack(dev)
    batch = 96
    meta = dict(version='0.7',stage=stage,device=torch.cuda.get_device_name(),torch=torch.__version__,
                seed=seed,batch=batch,base='google/mt5-small@'+BASE,parent=PARENT,
                train=len(rows),dev=len(dev),epochs=epochs,trace=[],output=len(chars),
                parameters=sum(p.numel() for p in net.parameters()),
                tuned=sum(p.numel() for p in net.parameters() if p.requires_grad))
    if audio:
        meta.update(previous=sha(language),aligned={p:len(aligned(work,p)) for p in ['train','dev']})
    print(meta,flush=True)
    (work/'tokens.json').write_text(json.dumps(chars,ensure_ascii=False),'utf8')
    (work/(stage+'-hashes.json')).write_text(json.dumps(registry),'utf8')
    parts = defaultdict(list)
    for key,p in net.named_parameters():
        if p.requires_grad:
            prior = key.split('.')[1] in ('bias','final','layers','boundary')
            parts[key.split('.')[0] if prior else 'new'].append(p)
    lr = dict(encoder=1.8e-5,decoder=9e-5,new=.00055)
    opt = torch.optim.AdamW([dict(params=g,rate=lr[k]*(.22 if audio else 1)) for k,g in parts.items()],
                            weight_decay=.008,betas=(.9,.98),fused=True)
    n = sum(math.ceil(len(g)/batch) for g in data[1].values())
    peak = -1.
    step = 0
    auxw = torch.tensor([1.,1.45,3.5],device='cuda')
    for epoch in range(1,epochs+1):
        net.train()
        total = torch.zeros((),device='cuda')
        for x,h,r,z,y in batches(data,batch,rng):
            step += 1
            factor = min(1.,step/(18 if audio else 95))*(.22+.78*math.cos(math.pi/2*step/(n*epochs)))
            for g in opt.param_groups:
                g['lr']=factor*g['rate']
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda',dtype=torch.bfloat16):
                out,aux=net(x,h,r)
                loss=F.cross_entropy(out.flatten(0,1),z.flatten())
                loss+=.55*F.cross_entropy(aux.flatten(0,1),y.flatten(),weight=auxw)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
            opt.step()
            total+=loss.detach()
            if step%200==0:
                print(stage,epoch,step,round(float(loss),4),round(time.monotonic()-start,1),flush=True)
        row=measure(net,valid,batch)
        row.update(epoch=epoch,loss=float(total)/n,seconds=round(time.monotonic()-start,2))
        meta['trace'].append(row)
        print('epoch',row,flush=True)
        if row['score']>peak:
            peak=row['score']
            file=work/(stage+'.safetensors')
            save_file({k:v.detach().cpu().contiguous() for k,v in net.state_dict().items()},str(file))
            meta.update(selected=epoch,sha256=sha(file))
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        (work/(stage+'.json')).write_text(json.dumps(meta,indent=2),'utf8')


if __name__=='__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('work',type=Path)
    parser.add_argument('parent',type=Path)
    parser.add_argument('--audio',action='store_true')
    parser.add_argument('--epochs',type=int)
    a=parser.parse_args()
    train(a.work,a.parent,a.audio,a.epochs or (2 if a.audio else 5))
