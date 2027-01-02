"""Train a single fp16 repair head with rehearsal and selective distillation.

Reuse only training shards. The older head supplies soft boundaries on its
original domains, the conversational head on the new ones. Never distil a
wrong decision. If corrected spans disagree with the labels, only the
supervised objective remains. No teacher is needed at inference.
"""
import argparse,math,random,time
from pathlib import Path
import torch
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from field19 import digest,load,save
from fit19 import Head,epoch,objective,batches
from revblend19 import ROUNDS,score
from dataset19 import SEED


def divergence(logits,target,tau):
    a=(logits/tau).log_softmax(-1)
    b=(target/tau).log_softmax(-1)
    return (b.exp()*(b-a)).sum(-1)*tau**2


def transfer(z,soft,at,targets,tau):
    mode,n=targets.unbind(1)
    token=torch.arange(z.size(1),device=z.device)[None,:]
    invalid=(token==0)|(token>=n[:,None])
    def read(v):
        return (v[:,0,11:],v[:,:,6:11].transpose(1,2).masked_fill(invalid[:,None,:],-1.e4),
                v[:,:,:6])
    c,p,v=read(z)
    cc,pp,vv=read(soft)
    move=mode>0
    ok=cc.argmax(-1).eq(mode)&(~move|pp.argmax(-1).eq(at).all(-1))
    category=divergence(c,cc,tau)
    boundaries=divergence(p,pp,tau).mean(-1)*move
    roles=(divergence(v,vv,tau)*~(invalid|(token==n[:,None]-1))).sum(1)/(n-2)
    return ((category+.65*roles+boundaries)*ok).mean(),ok.sum()


def sources(work):
    inputs={}
    keys={}
    for label in ROUNDS:
        folder=work/label/'text-revision'
        cache=folder/'embeddings'
        spec=load(cache/'index.json')
        assert spec['source']==digest(folder/'examples.json')==load(folder/'manifest.json')['sha']
        assert spec['features']==digest(Path(__file__).with_name('spans19.py'))
        for row in spec['train']+spec['valid']:
            assert digest(cache/row['path'])==row['sha']
        keys[label]=dict(samples=spec['source'],cache=digest(cache/'index.json'))
        inputs[label]=(cache,spec)
    return inputs,keys


def select(model,data,batch):
    stats={label:epoch(model,path,meta['valid'],batch) for label,(path,meta) in data.items()}
    return stats,sum(score(v) for v in stats.values())/len(stats)


def train(args):
    started=time.perf_counter()
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=True
    torch.manual_seed(SEED)
    rng=random.Random(SEED)
    out=args.work/args.name
    out.mkdir()
    data,keys=sources(args.work)
    rp=[args.work/name for name in ('blendrev','revision8')]
    info=[load(path/'train.json') for path in rp]
    for meta,folder in zip(info,rp):
        assert meta['weights']==digest(folder/'head.safetensors')
        assert meta['config']==info[0]['config'] and meta['kind']=='revision'
    def net():
        return Head(info[0]['config']).cuda()
    teachers=[]
    for folder in rp:
        m=net().eval().requires_grad_(False)
        m.load_state_dict(load_file(str(folder/'head.safetensors')))
        teachers.append(m)
    head=net()
    base,fresh=[m.state_dict() for m in teachers]
    head.load_state_dict({k:torch.lerp(v,fresh[k],args.start) for k,v in base.items()})
    opt=torch.optim.AdamW(head.parameters(),lr=args.lr,weight_decay=.035,fused=True)
    log=[]
    best=math.inf
    params=sum(z.numel() for z in head.parameters())
    gpu=torch.cuda.get_device_name()
    print(args.name,params,gpu,flush=True)
    for ep in range(1,args.epochs+1):
        plan=[]
        for tag,(path,meta) in data.items():
            ratio=args.rehearse if tag!='round8' else 1.
            for row in rng.sample(meta['train'],math.ceil(len(meta['train'])*ratio)):
                plan.append((tag,path,row))
        rng.shuffle(plan)
        steps=sum(math.ceil(row['size']/args.batch) for _,_,row in plan)
        # The original cache loader pipelines files. Use absolute paths so
        # mixed batches keep that prefetch behavior across corpora.
        shards=[dict(row,path=str(path/row['path'])) for tag,path,row in plan]
        origin=[int(tag in ('round7','round8')) for tag,_,row in plan
                for _ in range(math.ceil(row['size']/args.batch))]
        # Keep batches() in fixed shard order and shuffle rows locally.
        class Sampling:
            @staticmethod
            def shuffle(items):
                if items and not isinstance(items[0],dict):
                    rng.shuffle(items)
        sums=torch.zeros(4,device='cuda')
        head.train()
        for i,(x,f,r,y,b,t) in enumerate(batches(args.work,shards,args.batch,Sampling())):
            opt.zero_grad(set_to_none=True)
            phase=ep-1+i/steps
            warm=.30
            a=max(0.,(phase-warm)/(args.epochs-warm))
            opt.param_groups[0]['lr']=args.lr*min(1.,.05+phase/warm)*(.04+.48*(1+math.cos(math.pi*a)))
            group=origin[i]
            with torch.autocast('cuda',dtype=torch.bfloat16):
                with torch.no_grad():
                    soft=teachers[group](x,f,r,t[:,1])
                z=head(x,f,r,t[:,1])
            ce,_=objective(z,y,b,t)
            kl,count=transfer(z,soft,b,t,args.tau)
            loss=ce+args.distill*(1. if group==0 else args.new_domain)*kl
            loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(),2.)
            opt.step()
            sums[:2]+=torch.stack((ce.detach(),kl.detach()))*len(x)
            sums[2]+=count
            sums[3]+=len(x)
        assert len(origin)==steps==i+1
        stats,value=select(head,data,args.batch)
        summary=[(tag,v['editExact'],v['altered'])for tag,v in stats.items()]
        ce,kl,active,n=sums.tolist()
        report=dict(epoch=ep,train=dict(n=int(n),ce=ce/n,kl=kl/n,selected=int(active)),
                    panels=stats,objective=value)
        log.append(report)
        assert math.isfinite(value)
        if value<best:
            best=value
            chosen=ep
            save_file({k:v.detach().cpu().half().contiguous()for k,v in head.state_dict().items()},
                      out/'head.safetensors')
        seconds=round(time.perf_counter()-started,2)
        print(ep,summary,chosen,round(value,6),seconds,flush=True)
        save(out/'train.json',dict(kind='revision',parameters=params,config=info[0]['config'],
             device=gpu,torch=torch.__version__,seed=SEED,inputs=keys,sources=[m['weights']for m in info],
             trainer=digest(Path(__file__)),weights=digest(out/'head.safetensors'),selected=chosen,
             args={k:v for k,v in vars(args).items() if k!='work'},history=log,seconds=seconds,
             peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('name')
    p.add_argument('--epochs',type=int,default=7)
    p.add_argument('--batch',type=int,default=112)
    for key,value in {'lr':.000115,'start':.28,'distill':.45,'new_domain':.25,'tau':2.25,'rehearse':.19}.items():
        p.add_argument('--'+key,type=float,default=value)
    train(p.parse_args())
