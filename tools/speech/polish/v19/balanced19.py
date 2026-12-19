"""Expand the acoustic supervision with unseen *training* conversations and reading speakers.

Freeze tap mixing for the duration of this stage. A compact per-frame view of
the training bank limits mapped-file pressure. Validation always uses the
unrounded 5-layer forward path of the actual deployed reader.
"""
from pathlib import Path
from collections import Counter
import argparse,gc,math,random,time,hashlib,inspect
import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from margin19 import load_sets,report,utility,objective
from train_ctc19 import SEED,Reader,datasets,batches
from field19 import save,load,digest,fingerprint

EXTRA=('aishelltrain','conference19')


class Projection(Reader):
    def forward(self,features):
        if features.ndim!=3:
            return super().forward(features)
        x=F.dropout(features.float(),.10,self.training)
        x=F.dropout(F.gelu(self.project(x)),.12,self.training)
        return self.classify(x).float()


@torch.inference_mode()
def compact(rows,root,key,net,sha):
    dest=root/(key+'.fp16')
    meta=dest.with_suffix('.json')
    token=fingerprint([[v[2],len(v[0]),v[1]] for v in rows])
    recipe=hashlib.sha256(inspect.getsource(compact).encode()).hexdigest()
    sources=sorted({str(values.filename) for values,_,_ in rows})
    checks=sorted(load(Path(f).with_suffix('.json'))['hash'] for f in sources)
    headers=dict(fixed=sha,source=token,layers=checks,script=recipe,name=key,n=len(rows))
    length=sum(len(v[0]) for v in rows)
    if dest.exists() and meta.exists():
        known=load(meta)
        assert all(known[k]==v for k,v in headers.items()) and digest(dest)==known['sha']
    else:
        mix=net.mix.float().softmax(0).half()
        pending=dest.with_suffix('.partial')
        with pending.open('wb') as stream:
            for i in range(0,len(rows),48):
                x=np.concatenate([a for a,_,_ in rows[i:i+48]],axis=0)
                v=(torch.from_numpy(x).cuda()*mix).sum(-2,dtype=torch.float32)
                if not torch.isfinite(v).all():
                    raise ValueError('Invalid projected features')
                stream.write(v.half().contiguous().cpu().numpy().tobytes())
        assert pending.stat().st_size==length*2048
        pending.replace(dest)
        save(meta,dict(**headers,sha=digest(dest)))
    data=np.memmap(dest,dtype='<f2',mode='r',shape=(length,1024))
    values=[]
    start=0
    for a,y,name in rows:
        values.append((data[start:start+len(a)],y,name))
        start+=len(a)
    assert start==length
    print('projection',key,len(values),length,flush=True)
    return values


def bank(work,parent,initial,extension):
    pools,valid,cfg,counts,registry=load_sets(work,parent)
    tags=['clean','rooms','conference','microphone']
    # Keep only the validation frames in memory, so the large underlying
    # memory mappings can be released right after each training projection.
    for key in valid:
        valid[key]=[(np.array(a,copy=True),y,name) for a,y,name in valid[key]]
    if extension:
        for name in EXTRA[:extension]:
            subset,empty,usage,taps,reg=datasets(work/'extension',parent,[name])
            assert not empty and not reg['validation'] and taps==cfg['levels']
            assert not set(reg['train'])&set(sum(registry.values(),[]))
            registry['train']=sorted(registry['train']+reg['train'])
            counts.update({'extra/'+k:v for k,v in usage.items()})
            pools.append(subset)
            tags.append(name)
    folder=work/initial
    spec=load(folder/'train.json')
    assert spec['config']==cfg['config'] and spec['weights']==digest(folder/'reader.safetensors')
    student=Projection(**spec['config']).cuda()
    student.load_state_dict(load_file(folder/'reader.safetensors'))
    student.mix.requires_grad_(False)
    cache=work/('banks-'+initial)
    cache.mkdir(exist_ok=True)
    for i,key in enumerate(tags):
        pools[i]=compact(pools[i],cache,key,student,spec['weights'])
        gc.collect()
    return pools,valid,student,cfg,counts,registry,spec


def preserve(y,reference,x,frames,parts,temperature=1.6):
    # Match stable teacher posteriors over the same training frames. The
    # teacher is an earlier checkpoint, never the 4B comparator or a test ASR.
    with torch.no_grad():
        logits=reference(x)
        target=(logits/temperature).softmax(-1)
        confidence=logits.softmax(-1).amax(-1)
        mask=torch.arange(x.shape[1],device='cuda')[None,:]<torch.tensor(frames,device='cuda')[:,None]
        weight=torch.tensor([.09 if z[2]=='conference19' else 1. for z in parts],device='cuda')
        credit=mask*weight[:,None]*(.25+.75*confidence)
    loss=F.kl_div((y/temperature).log_softmax(-1),target,reduction='none').sum(-1)
    return (loss*credit).sum()/mask.sum().clamp_min(1)*temperature**2


def update(model,teacher,opt,center,batch,rng,args,channel=None):
    x,y,t,n,part=batch
    opt.zero_grad(set_to_none=True)
    model.train()
    if channel is None:
        loss,extra=objective(x,y,t,n,part,model,rng,args.penalty,args.margin)
    else:
        import consensus19
        loss,extra=consensus19.objective(x,y,t,n,part,model,rng,args.penalty,args.margin,channel)
    model.eval()
    kl=preserve(model(x),teacher,x,t,part)
    radius=sum((v-center[k]).square().sum() for k,v in model.named_parameters() if v.requires_grad)
    total=loss+args.anchor*radius+args.distill*kl
    total.backward()
    torch.nn.utils.clip_grad_norm_(model.parameters(),3.)
    opt.step()
    return torch.stack((loss.detach(),extra.detach(),kl.detach()))*len(t)


def constraints(record,base):
    # The gain on spontaneous speech may not mask more clean or room errors.
    if any(m['edits']>base[key]['edits'] or m['insertions']>base[key]['insertions']*1.04+1
           for key,m in record.items()):
        return 100.
    return utility(record,base)


def train(args):
    t0=time.perf_counter()
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=True
    torch.manual_seed(SEED+7)
    rng=random.Random(SEED+7)
    rival=random.Random(SEED+21)
    work=args.work
    dest=work/args.name
    assert not (dest/'train.json').exists()
    dest.mkdir(exist_ok=True)
    pools,valid,model,cfg,counts,registry,src=bank(work,args.parent,args.initial,0 if args.no_extension else 1 if args.reading_only else 2)
    save(dest/'registry.json',registry)
    paired=None
    if args.resume:
        folder=work/args.resume
        previous=load(folder/'train.json')
        assert (cfg['config']==previous['config'] and previous['levels']==cfg['levels'] and
                previous['weights']==digest(folder/'reader.safetensors'))
        assert load(folder/'registry.json')==registry
        base=load_file(folder/'reader.safetensors')
        assert torch.equal(model.mix.float().cpu(),base['mix'].float())
        model.load_state_dict(base)
        src=previous
    teacher=Projection(**cfg['config']).cuda().eval()
    teacher.load_state_dict(model.state_dict())
    teacher.requires_grad_(False)
    if args.paired:
        import consensus19
        paired,counts['channels']=consensus19.mine(teacher,pools)
    center=dict(teacher.named_parameters())
    moving={k:v.detach().clone() for k,v in teacher.state_dict().items()} if args.smooth else None
    opt=torch.optim.AdamW((v for v in model.parameters() if v.requires_grad),lr=args.lr,weight_decay=.02,fused=True)
    history=[]
    best=float('inf')
    for epoch in range(args.epochs+1):
        avg=[0.,0.,0.]
        if epoch:
            opt.param_groups[0]['lr']=args.lr*(.10+.90*math.cos(.5*math.pi*(epoch-1)/args.epochs)**2)
            part=[]
            for pool,num in zip(pools,args.sample):
                part.extend(rng.sample(pool,min(len(pool),num)))
            total=torch.zeros(3,device='cuda')
            for batch in batches(part,args.batch,rng):
                total+=update(model,teacher,opt,center,batch,rival,args,paired)
            avg=[round(v,6) for v in (total/len(part)).tolist()]
            assert all(map(math.isfinite,avg))
        orig={k:v.detach().clone() for k,v in model.state_dict().items()}
        # Average the full epoch trajectory from the release candidate.
        # Quantize and validate the actual deployable value, never the float shadow.
        if moving is not None:
            if epoch:
                for k,v in moving.items():
                    v.lerp_(orig[k],args.smooth)
            candidate=moving
        else:
            candidate=orig
        p={k:v.half().contiguous().cpu() for k,v in candidate.items()}
        if epoch==args.epochs:
            save_file(p,dest/'final.safetensors')
        model.load_state_dict(p)
        stats={name:report(model,rows) for name,rows in valid.items()}
        model.load_state_dict(orig)
        if not epoch:
            base=stats
        score=constraints(stats,base)
        if score<best:
            best,selected=score,epoch
            save_file(p,dest/'reader.safetensors')
        history.append(dict(epoch=epoch,loss=avg,score=score,**stats))
        elapsed=round(time.perf_counter()-t0,2)
        save(dest/'train.json',dict(config=cfg['config'],seed=SEED+7,device=torch.cuda.get_device_name(),
             torch=torch.__version__,levels=cfg['levels'],initial=src['weights'],split=counts,hold=cfg['hold'],
             weights=digest(dest/'reader.safetensors'),final=digest(dest/'final.safetensors') if epoch==args.epochs else None,
             registry=digest(dest/'registry.json'),
             parameters=sum(v.numel() for v in p.values()),selected=selected,seconds=elapsed,
             sources=cfg['sources'],history=history,peakBytes=torch.cuda.max_memory_allocated(),
             settings={k:v for k,v in vars(args).items() if k not in ('work','parent')}))
        print(epoch,avg,{k:(z['edits'],z['spans'],z['insertions'])for k,z in stats.items()},
              round(score,6),selected,elapsed,flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('name')
    p.add_argument('--initial',default='clean6')
    p.add_argument('--resume',help='Continue from a checkpoint with the same frozen mix and training register')
    p.add_argument('--paired',action='store_true')
    mode=p.add_mutually_exclusive_group()
    mode.add_argument('--no-extension',action='store_true')
    mode.add_argument('--reading-only',action='store_true')
    p.add_argument('--epochs',type=int,default=9)
    p.add_argument('--smooth',type=float,default=0.,help='EMA update fraction per epoch, zero disables')
    p.add_argument('--batch',type=int,default=56)
    p.add_argument('--sample',type=int,nargs=6,default=[6200,3900,5900,5200,8600,6400])
    p.add_argument('--anchor',type=float,default=.00042)
    p.add_argument('--lr',type=float,default=.00032)
    p.add_argument('--penalty',type=float,default=.024)
    p.add_argument('--margin',type=float,default=2.3)
    p.add_argument('--distill',type=float,default=.95)
    train(p.parse_args())

