"""Fine-tune the small word detector on local reductions plus ordinary speech.

The student has exactly the same shape as its initializer. The teacher is
used only while training, to penalize drift on the unmodified examples.
All checkpoints are evaluated at exported precision and selected on
unaltered speech by the same temporal AP as the original training run.
"""
from pathlib import Path
from collections import Counter
import argparse,math,random,time
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.numpy import load_file,save as encode
from field19 import digest,load,save
from voicefit19 import examples,batches,objective,evaluate
from voicing19 import Voicing
from voicedata19 import locations,TRAIN
from reduced19 import check
from weights19 import TAPS


def stabilize(student,teacher,mask):
    # Same time resolution. Limit distillation to informative frames. Scale
    # the negative running rate by the number of valid frames in this batch.
    t=teacher.detach()
    weights=torch.sigmoid(t+2)*mask.unsqueeze(-1)
    p=torch.sigmoid(t/1.6)
    loss=(F.softplus(student/1.6)-F.softplus(t/1.6)-(student-t)*p/1.6)*2.56
    return (loss*weights).sum()/weights.sum().clamp_min(1.)


def source(work,parent):
    records,meta=locations(work,parent)
    base=examples(work,records)
    added=[]
    files={}
    count=Counter()
    for name in TRAIN:
        rows,doc=check(work,records,name)
        files[name]=dict(activations=doc['hash'],metadata=digest(work/'reduced'/(name+'.json')))
        assert len(rows)==len(doc['records'])
        added.append(dict(train=rows,validation=[]))
        count.update(augmentations=len(rows),frames=sum(r[2]for r in rows))
    return base,added,files,count,meta


def interleave(base,aug,rng):
    # Round-robin by batches. Maintain bounded RAM when the two streams
    # are open. Both iterators see *every* item once per epoch.
    a=batches(base,'train',rng,block=280)
    b=batches(aug,'train',rng,block=280)
    while True:
        ok=False
        for k in range(5):
            repeated=k in (1,4)
            q=next(b if repeated else a,None)
            if q is not None:
                ok=True
                yield q,repeated
        if not ok:
            break


def train(work,parent,tag,seed=191972,epochs=7,peak=.00065,strength=1.45,retain=.22):
    assert tag.isalnum() and 0<peak<.01 and epochs>=2 and 0<strength<=6 and 0<=retain<=4
    dest=work/tag
    dest.mkdir(exist_ok=False)
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.30)
    torch.manual_seed(seed)
    torch.backends.cudnn.benchmark=False
    torch.backends.cudnn.deterministic=True
    rng=random.Random(seed)
    base,aug,files,count,meta=source(work,parent)
    init=work/'softC/voicing.safetensors'
    frozen=load(work/'softC/train.json')
    assert digest(init)==frozen['weights'] and frozen['levels']==list(TAPS)
    arrays={k:torch.from_numpy(v.astype(np.float32))for k,v in load_file(str(init)).items()}
    teacher=Voicing().cuda().eval()
    teacher.load_state_dict(arrays,strict=True)
    teacher.requires_grad_(False)
    net=Voicing().cuda()
    net.load_state_dict(arrays,strict=True)
    opt=torch.optim.AdamW(net.parameters(),lr=peak,weight_decay=.009)
    steps=sum(math.ceil(len(x['train'])/56) for x in base+aug)
    plan=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=peak,total_steps=epochs*steps,
                                      pct_start=.1,div_factor=7,final_div_factor=8)
    best=-1.
    history=[]
    file=dest/'voicing.safetensors'
    code={s:digest(Path(__file__).with_name(s+'.py')) for s in
          ('voicing19','voicelist19','voicedata19','voicefit19','reduced19','reducedfit19')}
    hashes={k:meta['proof']['inputs'][k]['features']for k in TRAIN}
    info=dict(levels=list(TAPS),features=hashes,additional=files,augmentation=dict(count),parent=frozen['weights'],
              parameters=sum(v.numel()for v in net.parameters()),tag=tag,seed=seed,epochs=epochs,
              peak=peak,strength=strength,retain=retain,source=digest(work/'wordpath/registry.json'),
              counts=meta['totals'],code=code,selection='temporal AP on original validation turns',history=history,
              system=[torch.__version__,torch.cuda.get_device_name()])
    print('init',tag,count,steps,flush=True)
    begin=time.monotonic()
    for e in range(1,epochs+1):
        net.train()
        num=0
        total=torch.zeros((),device='cuda')
        for (x,mask,y,_),augmented in interleave(base,aug,rng):
            opt.zero_grad(set_to_none=True)
            preds=net(x,mask)
            loss=objective(preds,mask,y,strength if augmented else 3.2,1.)
            if not augmented and retain:
                loss=loss+retain*stabilize(preds,teacher(x,mask),mask)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),5.)
            opt.step()
            plan.step()
            num+=1
            total+=loss.detach()
        assert num==steps and math.isfinite(total.item())
        export=Voicing().cuda()
        weights={k:v.half()for k,v in net.state_dict().items()}
        export.load_state_dict(weights,strict=True)
        scores=evaluate(export,base,rng)
        row=dict(epoch=e,loss=round(total.item()/steps,7),**scores)
        history.append(row)
        if scores['ap']>best:
            best=scores['ap']
            file.write_bytes(encode({k:v.cpu().numpy()for k,v in weights.items()}))
            info.update(selected=e,weights=digest(file),best=best)
        save(dest/'train.json',info)
        print(e,row['loss'],best,scores['ap'],[scores['at'].get(str(t),{}).get('recalled',0)
                   for t in (80,90,95,98)],int(time.monotonic()-begin),flush=True)
    info.update(complete=True,seconds=round(time.monotonic()-begin,1),maxMemory=torch.cuda.max_memory_reserved())
    save(dest/'train.json',info)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('tag')
    p.add_argument('--seed',type=int,default=191972)
    p.add_argument('--epochs',type=int,default=7)
    p.add_argument('--peak',type=float,default=.00065)
    p.add_argument('--strength',type=float,default=1.45)
    p.add_argument('--retain',type=float,default=.22)
    train(**vars(p.parse_args()))

