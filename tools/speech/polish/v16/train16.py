"""Train length/location and conditional restoration using the released, fixed 1.5 backbone."""
from collections import defaultdict,Counter
from pathlib import Path
import torch,sys,json,math,time,random
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from backend16 import graph
from cuda16 import from_graph
from head16 import GapHead
from bundle16 import read,sha,write
from samples16 import make,SEED

def pack(rows,vocab):
    bins=defaultdict(list)
    for s,i,miss in rows:
        n=len(miss)
        ids=[2]+[vocab.get(c.lower(),1) for c in s]+[3]
        hole=i+1 if n else 0
        clean=ids[:hole]+[4]*n+ids[hole:]
        size=math.ceil(len(clean)/12)*12
        bins[size].append([ids+[0]*(size-len(ids)),clean+[0]*(size-len(clean)),
                          [hole,n]+[vocab[c] for c in miss]+[0]*(size-2-n)])
    return {n:torch.tensor(v,dtype=torch.long,device='cuda') for n,v in bins.items()}

def batches(bins,batch,shuffle):
    chunks=[]
    for size,rows in bins.items():
        if shuffle:rows=rows[torch.randperm(len(rows),device='cuda')]
        chunks.extend(rows.split(batch))
    if shuffle:shuffle.shuffle(chunks)
    for x in chunks:yield x.unbind(1)

def forward(net,head,rows):
    ids,masked,meta=rows
    b=len(ids)
    with torch.no_grad():
        base=net(torch.cat([ids,masked]))
        layers=[z[:b].float() for z in base[1:]]
        pos,idx=(masked==4).nonzero(as_tuple=True)
        slices=[z[b:][pos,idx].float() for z in base[1:]]
        l=base[0][b:][pos,idx].float()
        target=meta[pos,idx-meta[pos,0]+2]
    with torch.autocast('cuda',dtype=torch.bfloat16):
        intent,width=head(layers)
        selected=head.fill(slices,l,net.word.weight.float())
    valid=(ids[:,:-1]>=5)&(ids[:,1:]>=5)
    hit=meta[:,0,None]==torch.arange(1,ids.size(1),device='cuda')
    valid|=hit
    # x[:,0] is [CLS]. A hole before token i is at the boundary i-1.
    return intent.float(),width.float(),selected.float(),l,valid,hit,meta[:,1],target

@torch.no_grad()
def evaluate(net,head,dev):
    counts=Counter()
    head.eval()
    for batch in batches(dev,72,None):
        intent,width,score,prior,active,hit,length,target=forward(net,head,batch)
        best=intent.masked_fill(~active,-50).argmax(1)
        found=hit.gather(1,best[:,None]).squeeze(1)
        yes=(length>0)
        size=width[torch.arange(len(best),device='cuda'),best].argmax(1)+1
        likely=intent.amax(1)>0
        counts.update(n=len(best),gaps=int(yes.sum()),located=int(found.sum()),joint=int((found&(size==length)).sum()),
                      tokens=len(target),source=int((prior.argmax(-1)==target).sum()),rebuilt=int((score.argmax(-1)==target).sum()),
                      alerts=int((~yes&likely).sum()))
    counts['score']=counts['joint']+counts['rebuilt']-counts['alerts']*.5
    return dict(counts)

def train(w,adapt):
    started=time.monotonic()
    seed=SEED+adapt
    rng=random.Random(seed)
    torch.manual_seed(seed)
    torch.set_num_threads(3)
    folder=w/'candidate'
    stage='aligned' if adapt else 'detect'
    cfg=read(folder/'generator.json')
    vocab=read(folder/'characters.json')
    net=from_graph(*graph(folder,cfg),len(vocab))
    head=GapHead().cuda()
    parent=cfg['parent']
    if adapt:
        path=w/'detect.safetensors'
        parent=sha(path)
        assert parent==read(w/'detect.json')['sha256']
        head.load_state_dict(load_file(path))
    data,info,registry=make(w,vocab,adapt)
    write(w/(stage+'-hashes.json'),registry)
    tr,dev=[pack(data[x],vocab) for x in ('train','dev')]
    epochs=3 if adapt else 6
    batch=88
    steps=sum(math.ceil(len(v)/batch) for v in tr.values())
    meta=dict(version='1.6',stage=stage,base=cfg['parent'],device=torch.cuda.get_device_name(),torch=torch.__version__,
              epochs=epochs,seed=seed,parent=parent,info=info,batch=batch,tuned=sum(t.numel() for t in head.parameters()),trace=[])
    print(meta,flush=True)
    opt=torch.optim.AdamW(head.parameters(),fused=True,weight_decay=.028,betas=(.9,.985))
    step=0
    peak=-1e9
    for epoch in range(epochs+1):
        if epoch:
            head.train()
            cum=torch.zeros((),device='cuda')
            for rows in batches(tr,batch,rng):
                step+=1
                opt.param_groups[0]['lr']=(.00016 if adapt else .00055)*min(1,step/45)*(.12+.88*math.cos(math.pi*.5*step/(steps*epochs)))
                opt.zero_grad(set_to_none=True)
                intent,width,score,orig,valid,hit,size,t=forward(net,head,rows)
                # Pointwise labels include clean turns. Listwise ranking is confined
                # to rows that contain a real or simulated omission.
                weights=(1+hit.float()*8)*valid.float()
                loss=(F.binary_cross_entropy_with_logits(intent,hit.float(),reduction='none')*weights).sum()/weights.sum().clamp_min(1)
                which=hit.long().argmax(1)
                ranking=F.cross_entropy(intent.masked_fill(~valid,-45),which,reduction='none')
                loss+=.20*(ranking*(size>0)).sum()/(size>0).sum().clamp_min(1)
                targets=width[torch.arange(len(size),device='cuda'),which]
                loss+=.24*F.cross_entropy(targets,size-1,ignore_index=-1,reduction='sum')/(size>0).sum().clamp_min(1)
                if len(t):
                    loss+=.20*F.cross_entropy(score,t)+.007*(score-orig).square().mean()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(head.parameters(),1.,error_if_nonfinite=True)
                opt.step()
                cum+=loss.detach()
        row=evaluate(net,head,dev)
        row.update(epoch=epoch,elapsed=round(time.monotonic()-started,2),loss=float(cum)/steps if epoch else None)
        meta['trace'].append(row)
        print(row,flush=True)
        if row['score']>peak and epoch:
            file=w/(stage+'.safetensors')
            save_file({k:v.detach().cpu() for k,v in head.state_dict().items()},str(file))
            meta.update(sha256=sha(file),selected=epoch)
            peak=row['score']
        meta['peakBytes']=torch.cuda.max_memory_allocated()
        write(w/(stage+'.json'),meta)
if __name__=='__main__':train(Path(sys.argv[1]),'--aligned' in sys.argv)
