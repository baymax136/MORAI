"""Equal-size domain adaptation on spontaneous single-speaker conference turns.

Select only on held-out dates and original held-out speakers. The audio
test sets and ASR outputs are never inputs to the optimizer or selector.
"""
import argparse,math,random,time
from pathlib import Path
import torch
from safetensors.torch import load_file,save_file
from field19 import digest,load,save
from train_ctc19 import SEED,Reader,datasets,validate,batches,losses


def groups(work,parent,initial):
    config=load(initial/'train.json')
    assert config['robust'] and config['weights']==digest(initial/'reader.safetensors')
    sources=config['sources']
    clean,base,count,levels,registry=datasets(work,parent,sources,config['hold'])
    assert registry==load(initial/'registry.json')
    indoors,far,_,taps,room=datasets(work/'rooms',parent,sources,config['hold'])
    assert levels==taps and all(set(v)<=set(registry[k]) for k,v in room.items())
    new,day,extra,taps,add=datasets(work,parent,['conference19'])
    assert levels==taps==config['levels']
    count.update(extra)
    for key,v in add.items():
        registry[key]=sorted(set(registry[key]+v))
    assert not set(registry['train'])&set(registry['validation'])
    return [clean,indoors,new],dict(clean=base,rooms=far,conference=day),config,count,registry


def evaluate(net,validation):
    # Quantize before scoring; use exactly the same tensors as in the release.
    params={k:v.detach().half().contiguous().cpu() for k,v in net.state_dict().items()}
    previous={k:v.detach().clone() for k,v in net.state_dict().items()}
    net.load_state_dict(params)
    stats={k:validate(net,v) for k,v in validation.items()}
    net.load_state_dict(previous)
    return stats,params


def choose(stats,original):
    def cost(r):
        return r['per']+.012*r['loss']
    # Reject meaningful regressions on either earlier held-out condition.
    if any(stats[k]['per']>original[k]['per']+.0015 for k in ('clean','rooms')):
        return 100.
    return sum(weight*cost(stats[k]) for k,weight in [('clean',.39),('rooms',.20),('conference',.41)])


def train(args):
    torch.set_num_threads(3)
    torch.manual_seed(SEED)
    torch.backends.cuda.matmul.allow_tf32=True
    rng=random.Random(SEED)
    root=args.work
    folder=root/args.name
    folder.mkdir(exist_ok=True)
    initial=root/args.initial
    (clean,rooms,new),valid,src,counts,registry=groups(root,args.parent,initial)
    assert folder.resolve()!=initial.resolve()
    save(folder/'registry.json',registry)
    net=Reader(**src['config']).cuda()
    net.load_state_dict(load_file(initial/'reader.safetensors'))
    initial_weights={k:v.detach().clone() for k,v in net.state_dict().items()}
    opt=torch.optim.AdamW(net.parameters(),lr=args.lr,weight_decay=.02,fused=True)
    start=time.monotonic()
    history=[]
    best=1e6
    for epoch in range(args.epochs+1):
        cost=0.
        if epoch:
            opt.param_groups[0]['lr']=args.lr*(.15+.85*math.cos(.5*math.pi*(epoch-1)/args.epochs)**2)
            rows=new+rng.sample(clean,args.clean)+rng.sample(rooms,args.room)
            net.train()
            total=torch.zeros((),device='cuda')
            for x,y,t,n,_ in batches(rows,args.batch,rng):
                opt.zero_grad(set_to_none=True)
                loss,_=losses(net,x,y,t,n)
                diff=sum((v-initial_weights[k]).square().sum() for k,v in net.named_parameters())
                (loss+args.anchor*diff).backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(),3.)
                opt.step()
                total+=loss.detach()*len(n)
            cost=round(float(total)/len(rows),6)
            assert math.isfinite(cost)
        stats,params=evaluate(net,valid)
        if not epoch:
            original=stats
        value=choose(stats,original)
        if value<best:
            best=value
            selected=epoch
            save_file(params,folder/'reader.safetensors')
        elapsed=round(time.monotonic()-start,1)
        history.append(dict(epoch=epoch,train=cost,score=value,**stats))
        print(epoch,cost,{k:v['per'] for k,v in stats.items()},'best',selected,elapsed,flush=True)
        save(folder/'train.json',dict(seed=SEED,device=torch.cuda.get_device_name(),config=src['config'],
             torch=torch.__version__,hold=src['hold'],levels=src['levels'],learningRate=args.lr,
             epochs=args.epochs,anchor=args.anchor,batch=args.batch,parameters=sum(v.numel() for v in params.values()),
             split=counts,selected=selected,history=history,clean=args.clean,room=args.room,
             weights=digest(folder/'reader.safetensors'),registry=digest(folder/'registry.json'),
             initial=src['weights'],sources=src['sources']+['conference19'],seconds=elapsed,
             peakBytes=torch.cuda.max_memory_allocated()))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('parent',type=Path)
    cli.add_argument('name')
    cli.add_argument('--initial',default='dual4')
    cli.add_argument('--clean',type=int,default=7900)
    cli.add_argument('--room',type=int,default=3900)
    cli.add_argument('--anchor',type=float,default=.00045)
    cli.add_argument('--batch',type=int,default=48)
    cli.add_argument('--epochs',type=int,default=10)
    cli.add_argument('--lr',type=float,default=.00048)
    train(cli.parse_args())
