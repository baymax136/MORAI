"""Continue only the open character head and its encoder. Keep the old disfluency engine."""
from pathlib import Path
import json,math,random,hashlib,sys,time
import torch
from torch.nn import functional as F
from safetensors.torch import save_file,load_file
from net15 import init
from fetch15 import fetch,REV
from data15 import populate,examples,SEED,save,load

def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def batches(items,batch,rng):
    buckets={}
    for a,b in items:buckets.setdefault(math.ceil(len(a)/12)*12,[]).append((a,b))
    data=[]
    for length,rows in buckets.items():
        rng.shuffle(rows)
        for i in range(0,len(rows),batch):
            chunk=rows[i:i+batch]
            padded=[[a+[0]*(length-len(a)),b+[0]*(length-len(b))] for a,b in chunk]
            data.append(torch.tensor(padded,dtype=torch.long))
    rng.shuffle(data)
    for row in data:yield row.cuda().unbind(1)

@torch.no_grad()
def measure(model,hold):
    model.eval()
    fields=torch.zeros(6,device='cuda',dtype=torch.long)
    for x,y in batches(hold,48,random.Random(SEED)):
        with torch.autocast('cuda',dtype=torch.bfloat16):
            output=model(x)
        v=output.float()
        z=v.argmax(-1)
        # Penalize changing a correct glyph, especially in a clean sentence.
        margin=v.amax(-1)-v.gather(-1,x.unsqueeze(-1)).squeeze(-1)
        changed=(z!=x)&(y>4)&(margin>1.5)
        real=(x!=y)&(y>4)
        fields+=torch.stack([(changed&(z==y)).sum(),changed.sum(),real.sum(),
                             (changed&~real).sum(),(~real.any(1)&changed.any(1)).sum(),(~real.any(1)).sum()])
    hits,pred,truth,bad,harm,clean=fields.tolist()
    return dict(hits=hits,proposals=pred,gold=truth,wrongChanges=bad,damaged=harm,correctInputs=clean,
                score=round(1.25*hits/max(pred+.25*truth,1),6))

def fit(w,adapt):
    started=time.monotonic()
    fetch(w)
    torch.set_num_threads(4)
    seed=SEED+int(adapt)
    torch.manual_seed(seed)
    net,vocab=init(w)
    stage='real' if adapt else 'open'
    parent=sha(w/'model.safetensors')
    if adapt:
        parent=sha(w/'open.safetensors')
        assert parent==load(w/'open.json')['sha256']
        net.load_state_dict(load_file(w/'open.safetensors'))
    net=net.cuda()
    net.word.requires_grad_(False)
    net.position.requires_grad_(False)
    net.first.requires_grad_(False)
    net.layers[:3].requires_grad_(False)
    save(w/'characters.json',vocab)
    catalog,real,registry,counts,ban=populate(w,vocab,adapt)
    registry={k:set(v) for k,v in registry.items()}
    if adapt:
        for k,vals in load(w/'open-hashes.json').items():registry[k].update(vals)
        assert not registry['dev']&registry['train']
    dev,_=examples(catalog,[],vocab,ban,'dev',SEED+10,8,registry)
    epochs=2 if adapt else 4
    bs=56
    meta=dict(version='1.5',base='google-bert/bert-base-chinese@'+REV,parent=parent,stage=stage,
              torch=torch.__version__,device=torch.cuda.get_device_name(),seed=seed,counts=counts,epochs=epochs,
              parameters=sum(v.numel() for v in net.parameters()),tuned=sum(v.numel() for v in net.parameters() if v.requires_grad),
              batch=bs,trace=[])
    print(stage,meta,flush=True)
    opt=torch.optim.AdamW([p for p in net.parameters() if p.requires_grad],fused=True,weight_decay=.01,betas=(.9,.98))
    peak=-1
    step=0
    for epoch in range(epochs+1):
        hist={}
        if epoch:
            net.train()
            total=torch.zeros((),device='cuda')
            data,hist=examples(catalog,real,vocab,ban,'train',seed+epoch*53,5 if adapt else 8,registry)
            steps=math.ceil(len(data)/bs)+4
            for i,(x,y) in enumerate(batches(data,bs,random.Random(seed+epoch))):
                opt.zero_grad(set_to_none=True)
                step+=1
                opt.param_groups[0]['lr']=(6e-6 if adapt else 1.65e-5)*min(1,step/42)*(.18+.82*math.cos(math.pi*.5*min(1,step/(steps*epochs))))
                with torch.autocast('cuda',dtype=torch.bfloat16):
                    logits=net(x)
                    losses=F.cross_entropy(logits.transpose(1,2),y,reduction='none')
                    edit=(x!=y)&(y>4)
                    weight=torch.where(edit,torch.where(x==4,1.,2.),.12)*(y>4)
                    loss=(losses*weight).sum()/weight.sum().clamp_min(1)
                    # Rank an ASR corruption below its correction, without treating
                    # masked tokens as evidence that the original was wrong.
                    mask=edit&(x>4)
                    delta=logits.gather(-1,x[...,None])-logits.gather(-1,y[...,None])
                    loss+=.18*(F.softplus(delta.squeeze(-1).float()+1)*mask).sum()/mask.sum().clamp_min(1)
                loss.backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),1.,error_if_nonfinite=True)
                opt.step()
                total+=loss.detach()
        metric=measure(net,dev)
        metric.update(epoch=epoch,seconds=round(time.monotonic()-started,2),examples=hist,loss=float(total)/(i+1) if epoch else None)
        meta['trace'].append(metric)
        print(metric,flush=True)
        if epoch and metric['score']>peak:
            peak=metric['score']
            target=w/(stage+'.safetensors')
            save_file({k:t.detach().contiguous().cpu() for k,t in net.state_dict().items()},str(target))
            meta.update(sha256=sha(target),selected=epoch)
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        save(w/(stage+'.json'),meta)
        assert not registry['dev']&registry['train']
        save(w/(stage+'-hashes.json'),{k:sorted(v) for k,v in registry.items()})
if __name__=='__main__':fit(Path(sys.argv[1]),'--real' in sys.argv)
