"""Specialize the single 1.9 repair head while rehearsing earlier decisions.

The older teacher covers quotation and slot rewrites. The conversational
teacher covers labels with weak restart cues. The new curriculum uses
ground-truth span labels and negative counterparts. At inference only one
ordinary head is loaded. No score or example from a field replay is read.
"""
from pathlib import Path
import time,random,math,argparse
from dataclasses import dataclass
import torch
from safetensors.torch import load_file,save_file
from field19 import load,save,digest
from mentor19 import sources,transfer,select
from fit19 import Head,objective,batches
from dataset19 import SEED


def corpus(work):
    data,proof=sources(work)
    folder=work/'round9'/'text-revision'
    path=folder/'embeddings'
    meta=load(folder/'manifest.json')
    keys=load(path/'index.json')
    assert meta['sha']==digest(folder/'examples.json')==keys['source']
    assert keys['features']==digest(Path(__file__).with_name('spans19.py'))
    for v in keys['train']+keys['valid']:
        assert digest(path/v['path'])==v['sha']
    proof['round9']=dict(samples=keys['source'],cache=digest(path/'index.json'))
    data['round9']=(path,keys)
    return data,proof


@dataclass
class Sampling:
    randomizer:random.Random
    size:int

    def shuffle(self,items):
        if items and isinstance(items[0],dict):
            self.randomizer.shuffle(items)
            self.labels=[s['domain'] for s in items for _ in range(math.ceil(s['size']/self.size))]
        else:
            self.randomizer.shuffle(items)


def shards(data,step,ratio,rng):
    files=[]
    for label,(path,sub) in data.items():
        available=sub['train']
        c=math.ceil(len(available)*ratio[label])
        files.extend(dict(v,path=str(path/v['path']),domain=label)for v in rng.sample(available,c))
    return files,sum(math.ceil(f['size']/step)for f in files)


def train(args):
    out=args.work/args.name
    out.mkdir()
    clock=time.perf_counter()
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=True
    rng=random.Random(SEED+241)
    torch.manual_seed(SEED+241)
    config=args.work/'blendrev'/'train.json'
    spec=load(config)
    data,proof=corpus(args.work)
    teacher=[]
    hashes=[]
    for tag in ('blendrev',args.second):
        folder=args.work/tag
        recipe=load(folder/'train.json')
        assert recipe['kind']=='revision' and recipe['config']==spec['config']
        assert recipe['weights']==digest(folder/'head.safetensors')
        net=Head(spec['config']).cuda().eval().requires_grad_(False)
        net.load_state_dict(load_file(str(folder/'head.safetensors')))
        teacher.append(net)
        hashes.append(recipe['weights'])
    net=Head(spec['config']).cuda()
    base,adapted=[t.state_dict() for t in teacher]
    net.load_state_dict({k:torch.lerp(v,adapted[k],args.start) for k,v in base.items()})
    # Optionally keep positional attention and the first layers fixed.
    if args.freeze:
        net.mix.requires_grad_(False)
        net.input.requires_grad_(False)
        net.scale.requires_grad_(False)
        for layer in list(net.layers)[:args.freeze-1]:
            layer.requires_grad_(False)
    params=[p for p in net.parameters() if p.requires_grad]
    print('parameters',sum(p.numel()for p in params),spec['parameters'],flush=True)
    opt=torch.optim.AdamW(params,lr=args.lr,weight_decay=.03,fused=True)
    best=math.inf
    log=[]
    for ep in range(1,args.epochs+1):
        # Early rehearsal of novel material, then a wider mixture with
        # ordinary text and the spontaneous speech corpus.
        t=(ep-1)/max(1,args.epochs-1)
        ratio=dict(round4=.11+.08*t,round5=.12+.06*t,round7=.10+.05*t,
                   round8=.44+.15*t,round9=1.-.60*t)
        files,steps=shards(data,args.batch,ratio,rng)
        total=torch.zeros(4,device='cuda')
        stream=Sampling(rng,args.batch)
        net.train()
        for i,(x,f,r,y,at,targets)in enumerate(batches(args.work,files,args.batch,stream)):
            phase=(ep-1+i/steps)/args.epochs
            opt.param_groups[0]['lr']=args.lr*min(.10+phase*13.5,1.)*(.55+.45*math.cos(math.pi*phase))
            label=stream.labels[i]
            new=label in ('round7','round8')
            novel=label=='round9'
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda',dtype=torch.bfloat16):
                with torch.no_grad():
                    guide=teacher[int(new)](x,f,r,targets[:,1])
                pred=net(x,f,r,targets[:,1])
            ce,_=objective(pred,y,at,targets)
            kd,used=transfer(pred,guide,at,targets,args.temperature)
            multiplier=args.strength*(.16 if novel else .32 if new else 1.)
            loss=ce+multiplier*kd
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params,2.)
            opt.step()
            total[0]+=len(x)*ce.detach()
            total[1]+=len(x)*kd.detach()
            total[2]+=used
            total[3]+=len(x)
        assert len(stream.labels)==steps==i+1
        stats,metric=select(net,data,args.batch)
        assert math.isfinite(metric)
        a,b,c,n=total.tolist()
        log.append(dict(epoch=ep,panels=stats,objective=metric,
                        train=dict(n=int(n),selected=int(c),crossEntropy=a/n,guidance=b/n)))
        if metric<best:
            best=metric
            chosen=ep
            arr={k:v.detach().cpu().half().contiguous()for k,v in net.state_dict().items()}
            save_file(arr,out/'head.safetensors')
        age=round(time.perf_counter()-clock,2)
        print(ep,[(v['editExact'],v['altered'])for v in stats.values()],chosen,round(metric,6),age,flush=True)
        save(out/'train.json',dict(kind='revision',parameters=spec['parameters'],config=spec['config'],
            inputs=proof,weights=digest(out/'head.safetensors'),trainer=digest(Path(__file__)),
            mentor=digest(Path(__file__).with_name('mentor19.py')),sources=hashes,seed=SEED+241,
            device=torch.cuda.get_device_name(),torch=torch.__version__,selected=chosen,seconds=age,history=log,
            peakBytes=torch.cuda.max_memory_allocated(),args={k:v for k,v in vars(args).items()if k!='work'}))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('name')
    p.add_argument('--second',default='mentorA')
    p.add_argument('--epochs',type=int,default=7)
    p.add_argument('--freeze',type=int,choices=range(4),default=1)
    p.add_argument('--batch',type=int,default=112)
    for key,v in dict(start=.44,lr=.000103,temperature=2.6,strength=.81).items():
        p.add_argument('--'+key,type=float,default=v)
    train(p.parse_args())
