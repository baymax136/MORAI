"""Distil spoken restarts into a small optional low-rank update.

Only teacher outputs compatible with annotated synthetic span boundaries
contribute to distillation. The original text head remains frozen. The
selected step is evaluated after casting both factors to deployment fp16.
"""
from pathlib import Path
import time,random,math,argparse
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file,save_file
from field19 import digest,load,save
from fit19 import Head,objective,batches
from mentor19 import sources,select,transfer
from curriculum19 import Sampling,shards
from adapter19 import CONFIG,UPDATE,shapes
from dataset19 import SEED


class Patch(nn.Module):
    def __init__(self,base,cols,rows,r):
        super().__init__()
        assert base.weight.shape==(rows,cols)
        self.base=base
        self.left=nn.Parameter(base.weight.new_zeros((rows,r)))
        self.right=nn.Parameter(base.weight.new_empty((r,cols)))
        nn.init.normal_(self.right,std=.026)

    def forward(self,x):
        with torch.autocast('cuda',enabled=False):
            weight=self.base.weight+(self.left@self.right)
        return F.linear(x,weight,self.base.bias)


def attach(head):
    for key,shape in UPDATE.items():
        obj=head
        parts=key.split('.')
        for k in parts[:-1]:
            obj=getattr(obj,k)
        setattr(obj,parts[-1],Patch(getattr(obj,parts[-1]),*shape))


def train(args):
    root=args.work/args.name
    root.mkdir(exist_ok=True)
    clock=time.perf_counter()
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=False
    seed=SEED+args.offset
    torch.manual_seed(seed)
    rng=random.Random(seed)
    data,proof=sources(args.work)
    folders=[args.work/t for t in ('blendrev',args.teacher)]
    recipes=[load(p/'train.json')for p in folders]
    cfg=recipes[0]['config']
    for p,m in zip(folders,recipes):
        assert m['weights']==digest(p/'head.safetensors') and m['kind']=='revision' and m['config']==cfg
    def model(path):
        head=Head(cfg).cuda().requires_grad_(False).eval()
        head.load_state_dict(load_file(str(path/'head.safetensors')))
        return head
    net=model(folders[0])
    attach(net)
    teacher=model(folders[1])
    targets={n:p for n,p in net.named_parameters() if p.requires_grad}
    assert {n:tuple(p.shape)for n,p in targets.items()}==shapes()
    nparam=sum(v.numel() for v in targets.values())
    config=dict(device=torch.cuda.get_device_name(),seed=seed,torch=str(torch.__version__),
                inputs=proof,sources=[m['weights'] for m in recipes],
                trainer=digest(Path(__file__)),adapter=digest(Path(__file__).with_name('adapter19.py')),
                args={k:v for k,v in vars(args).items() if k!='work'})
    print(args.name,nparam,config['device'],flush=True)
    opt=torch.optim.AdamW(targets.values(),lr=args.lr,weight_decay=.015,fused=True)
    history=[]
    best=math.inf
    total_time=0.
    resume=root/'optimizer.pt'
    weights=root/'update.safetensors'
    if resume.exists():
        obj=torch.load(resume,map_location='cpu',weights_only=True)
        assert obj['config']==config and obj['sha']==digest(weights)
        history,best,chosen,total_time=obj['history'],obj['best'],obj['chosen'],obj['seconds']
        with torch.no_grad():
            for k,p in targets.items():
                p.copy_(obj['params'][k])
        opt.load_state_dict(obj['opt'])
        rng.setstate(obj['state'])
        torch.set_rng_state(obj['cpu'])
        torch.cuda.set_rng_state(obj['gpu'])
    for ep in range(len(history)+1,args.epochs+1):
        ratios=dict(round4=.06,round5=.05,round7=args.seven,round8=1.)
        files,size=shards(data,args.batch,ratios,rng)
        stats=torch.zeros(4,device='cuda')
        net.train()
        for i,(x,f,r,y,b,t)in enumerate(batches(args.work,files,args.batch,Sampling(rng,args.batch))):
            phase=ep-1+i/size
            step=max(0.,(phase-.38)/(args.epochs-.38))
            opt.param_groups[0]['lr']=args.lr*min(.04+phase/.38,1.)*(.54+.46*math.cos(math.pi*step))
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda',dtype=torch.bfloat16):
                with torch.no_grad():
                    ref=teacher(x,f,r,t[:,1])
                out=net(x,f,r,t[:,1])
            ce,_=objective(out,y,b,t)
            kd,used=transfer(out,ref,b,t,args.temperature)
            loss=ce+args.strength*kd
            loss.backward()
            torch.nn.utils.clip_grad_norm_(targets.values(),2.,error_if_nonfinite=True)
            opt.step()
            stats[:2]+=torch.stack((ce.detach(),kd.detach()))*len(x)
            stats[2]+=used
            stats[3]+=len(x)
        assert i+1==size
        stable={k:p.detach().clone() for k,p in targets.items()}
        cast={k:v.half().contiguous() for k,v in stable.items()}
        with torch.no_grad():
            for k,p in targets.items():
                p.copy_(cast[k])
            report,_=select(net.eval(),data,args.batch)
            for k,p in targets.items():
                p.copy_(stable[k])
        from revblend19 import score
        value=sum(a*score(report[k]) for k,a in zip(('round4','round5','round7','round8'),(.09,.10,.29,.52)))
        ce,kd,hits,n=stats.tolist()
        assert math.isfinite(value)
        history.append(dict(epoch=ep,objective=value,panels=report,
                            train=dict(n=int(n),ce=ce/n,kd=kd/n,selected=int(hits))))
        if value<best:
            best=value
            chosen=ep
            save_file({k:v.cpu() for k,v in cast.items()},root/'next.safetensors')
            (root/'next.safetensors').replace(weights)
        seconds=round(total_time+time.perf_counter()-clock,2)
        print(ep,[(q['editExact'],q['altered'])for q in report.values()],chosen,round(value,6),seconds,flush=True)
        record=dict(kind='spoken',config=CONFIG,parameters=nparam,selected=chosen,history=history,
                    seconds=seconds,weights=digest(weights),**config)
        save(root/'train.json',record)
        torch.save(dict(config=config,sha=record['weights'],history=history,chosen=chosen,best=best,
                        seconds=seconds,params=stable,opt=opt.state_dict(),state=rng.getstate(),
                        cpu=torch.get_rng_state(),gpu=torch.cuda.get_rng_state()),root/'temp.pt')
        (root/'temp.pt').replace(resume)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('name')
    p.add_argument('--teacher',default='mentorA')
    p.add_argument('--epochs',type=int,default=12)
    p.add_argument('--batch',type=int,default=112)
    p.add_argument('--offset',type=int,default=316)
    p.add_argument('--lr',type=float,default=.00185)
    p.add_argument('--strength',type=float,default=.6)
    p.add_argument('--temperature',type=float,default=2.5)
    p.add_argument('--seven',type=float,default=.19)
    assert __debug__ and torch.cuda.is_available()
    train(p.parse_args())
