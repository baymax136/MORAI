"""Weak-voice update with ordinary speech rehearsal.

The base separator provides a reference on undistorted pairs. Only regions
where this reference is closer than the new prediction receive its auxiliary
gradient. This does not add another separator to the delivered system.
"""
from pathlib import Path
import argparse,time,math
import numpy as np
import torch
from safetensors.torch import load_file,save_file
from field19 import digest,load,save
from sidefit19 import (SEED,Separate,CONFIG,Corpus,objective,ordered,Frozen,frozen,check,
                       mixture,spectral,criteria)
from torch.nn.functional import avg_pool1d


def consistency(y,base,truth):
    est=ordered(y,truth)
    def power(z):
        return avg_pool1d(z.square(),800,400)
    with torch.no_grad():
        guide=ordered(base,truth)
        old=power(guide-truth)
        new=power(est-truth)
        active=(old<new*.88)&(power(truth)>.008)
    q=power(guide-est)
    return (active*q/(old+.18)).sum()/max(1,q.numel())


def objective_score(table,original):
    x,y=criteria(table)
    ref,weak=criteria(original)
    # An improved result must also pass each ordinary principal topic.
    if x<ref or y<weak:
        return -10000.
    for group in ('ordinary/conference19','ordinary/aishelltrain'):
        for name,tol in (('siGain',.10),('agreement',.015),('main',.15)):
            if table[group][name]+tol<original[group][name]:
                return -10000.
    return .62*x+.38*y


def fit(a):
    start=time.monotonic()
    torch.manual_seed(SEED+420)
    torch.set_num_threads(3)
    torch.backends.cuda.matmul.allow_tf32=False
    torch.backends.cudnn.benchmark=False
    src=a.work/'iso50'
    parent=load(src/'train.json')
    assert parent['weights']==digest(src/'filter.safetensors')
    data=Corpus(a.work)
    folder=a.work/a.name
    folder.mkdir(exist_ok=True)
    save(folder/'registry.json',data.registry)
    assert digest(folder/'registry.json')==parent['registry'] and data.inputs==parent['inputs']
    guide=Frozen(a.models,a.work/'dual17')
    assert guide.key==parent['training']['teacher']
    params=dict(steps=a.steps,period=a.period,lr=a.lr,batch=a.batch,seed=SEED+420,
                teacher=guide.key,initial=parent['weights'],trainer=digest(Path(__file__)),
                rehearsal=digest(Path(__file__).with_name('sidefit19.py')))
    def model():
        net=Separate(**CONFIG).cuda()
        net.load_state_dict(load_file(str(src/'filter.safetensors')))
        return net
    net=model().train()
    initial,average,probe=[model().eval().requires_grad_(False)for j in range(3)]
    assert sum(z.numel() for z in net.parameters())==parent['parameters']
    optim=torch.optim.AdamW(net.parameters(),lr=a.lr,betas=(.92,.98),weight_decay=.013)
    state=folder/'resume.pt'
    out=folder/'filter.safetensors'
    history=[]
    best=-math.inf
    offset=0.
    if state.exists():
        z=torch.load(state,map_location='cpu',weights_only=True)
        assert z['training']==params and digest(out)==z['weights']
        net.load_state_dict(z['model'])
        average.load_state_dict(z['ema'])
        optim.load_state_dict(z['optim'])
        torch.set_rng_state(z['cpu'])
        torch.cuda.set_rng_state(z['gpu'])
        history=z['history']
        best,chosen,offset=z['score'],z['selected'],z['seconds']
    print(a.name,torch.cuda.get_device_name(),len(history),flush=True)
    windows={k:torch.hann_window(k,device='cuda')for k in (256,768)}
    sums=torch.zeros(5,device='cuda')
    for step in range(1+history[-1]['step'] if history else 0,a.steps+1):
        if step:
            phase=step/a.steps
            rng=np.random.default_rng(SEED+70000+step)
            rate=.12+.13*(1.+math.cos(math.pi*phase))*.5
            weak=rng.random()<rate
            draw=mixture if weak else Corpus.draw
            frames=(3,2,3,4,2,3)[step%6]*16000
            clean=draw(data,rng,'train',frames,a.batch)
            noisy=clean.sum(1)
            optim.param_groups[0]['lr']=a.lr*min(1.,.12+phase*12.)*(.55+.45*math.cos(math.pi*phase))
            optim.zero_grad(set_to_none=True)
            est=net(noisy)
            si_loss,si=objective(est,clean)
            semantic,details=guide.distance(est,clean)
            detail=spectral(est,clean,windows)
            anchor=consistency(est,initial(noisy),clean) if not weak else est.new_zeros(())
            loss=si_loss+1.6*semantic+1.3*detail+1.85*anchor
            loss.backward()
            torch.nn.utils.clip_grad_norm_(net.parameters(),3.,error_if_nonfinite=True)
            optim.step()
            with torch.no_grad():
                torch._foreach_lerp_(list(average.parameters()),list(net.parameters()),max(.005,2./(step+1)))
                sums+=torch.stack([si.mean(),semantic,details[-1],detail,anchor])
            if step%100==0:
                print(step,'metrics',[round(k,4)for k in (sums*.01).tolist()],
                      'sec',round(offset+time.monotonic()-start,2),flush=True)
                sums.zero_()
        if step%a.period and step!=a.steps:
            continue
        state16=frozen(average)
        probe.load_state_dict(state16)
        quality=check(probe,guide,data,4)
        score=objective_score(quality,history[0]['held'] if history else quality)
        assert math.isfinite(score)
        history.append(dict(step=step,held=quality,score=score))
        if score>best:
            best,chosen=score,step
            save_file(state16,folder/'pending.safetensors')
            (folder/'pending.safetensors').replace(out)
        seconds=round(offset+time.monotonic()-start,3)
        print('check',step,chosen,round(score,5),[round(t,5) for t in criteria(quality)],flush=True)
        doc=dict(kind='separate',training=params,config=CONFIG,parameters=parent['parameters'],
                 registry=parent['registry'],inputs=data.inputs,weights=digest(out),
                 history=history,selected=chosen,score=best,seconds=seconds)
        save(folder/'train.json',doc)
        torch.save(dict(**doc,model=net.state_dict(),ema=average.state_dict(),optim=optim.state_dict(),
                        cpu=torch.get_rng_state(),gpu=torch.cuda.get_rng_state()),folder/'temp.pt')
        (folder/'temp.pt').replace(state)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('models',type=Path)
    p.add_argument('name')
    p.add_argument('--steps',type=int,default=7200)
    p.add_argument('--period',type=int,default=800)
    p.add_argument('--batch',type=int,default=7)
    p.add_argument('--lr',type=float,default=.00013)
    assert __debug__ and torch.cuda.is_available()
    fit(p.parse_args())
