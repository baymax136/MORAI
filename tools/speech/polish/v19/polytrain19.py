"""Learn and select the concurrency detector on disjoint TRAIN dates only."""
from collections import Counter
from pathlib import Path
import argparse,math,random,time

import numpy as np
import torch
from torch.nn import functional as F
from safetensors.torch import save_file
from field19 import load,save,h,letters,digest,fingerprint
from frames19 import read_frames
from layerset19 import PANEL
from speaker19 import Concurrency

SEED=190287
TAPS=(12,16,20,22,24)


def supervision(row,frames,positive,single):
    # The last of each group of 13 encoder frames spans just 40 ms.
    steps=np.arange(frames)
    at=steps//13*16000+np.minimum(15760,steps%13*1280+560)
    if not positive:
        y=np.zeros((frames,3),np.float32)
        y[:,2]=np.nan  # No frame-level speech target for isolated controls.
        return y
    ids=sorted({p for a,b,p,n in row['spans']})
    voices=np.zeros((len(ids),frames),bool)
    main=np.zeros_like(voices)
    for a,b,s,n in row['spans']:
        i=ids.index(s)
        active=(at>=a)&(at<b)
        voices[i]|=active
        if n>=single and b-a>=.45*16000:
            main[i]|=active
    overlap=voices.sum(0)>=2
    solid=main.sum(0)>=2
    heard=voices.any(0)
    return np.stack([overlap,solid,heard],-1).astype('f')


def dataset(work,single):
    sets={'train':[],'validation':[]}
    refs={k:set() for k in sets}
    files=set()
    temporal={}
    stats=Counter()
    for tag in (PANEL,'conference19','speech19','fleurstrain','foreigntrain'):
        levels,items=read_frames(work,tag)
        assert tuple(levels)==TAPS
        temporal[tag]=load(work/'layers'/(tag+'.json'))['hash']
        for r,x in items:
            if tag in (PANEL,'conference19'):
                split=r['split']
            elif tag in ('speech19','foreigntrain'):
                split='validation' if r['speaker'] in (5,14,13) else 'train'
            else:
                split='validation' if int(h(letters(r['expected']))[:5],16)%12==0 else 'train'
            if tag not in (PANEL,'conference19') and int(h(r['sha256'])[:4],16)%3:
                continue
            if tag=='conference19' and split=='train' and int(h(r['sha256'])[:4],16)%2:
                continue
            assert r['sha256'] not in files
            files.add(r['sha256'])
            refs[split].add(h(letters(r['expected'])))
            y=supervision(r,len(x),tag==PANEL,single)
            stats.update({split+'/'+tag:1,split+'/frames':len(x),split+'/overlap':int(y[:,0].sum()),
                          split+'/solid':int(y[:,1].sum())})
            sets[split].append((x,y,tag))
        print('loaded',tag,len(sets['train']),len(sets['validation']),flush=True)
    assert not refs['train']&refs['validation']
    print('split',dict(stats),flush=True)
    return sets,{k:sorted(v)for k,v in refs.items()},dict(stats),temporal


def batches(cases,step,randomizer=None):
    idx=list(range(len(cases)))
    if randomizer:
        randomizer.shuffle(idx)
    idx.sort(key=lambda j:len(cases[j][0])//(28 if randomizer else 1))
    chunks=[idx[j:j+step] for j in range(0,len(idx),step)]
    if randomizer:
        randomizer.shuffle(chunks)
    for group in chunks:
        n=len(group)
        rows=[cases[k] for k in group]
        length=max(len(x) for x,y,s in rows)
        feats=np.zeros((n,length,5,1024),'f2')
        labels=np.full((n,length,3),np.nan,'f4')
        for i,(x,y,s) in enumerate(rows):
            feats[i,:len(x)]=x
            labels[i,:len(y)]=y
        u=torch.from_numpy(feats).cuda()
        targets=torch.from_numpy(labels).cuda()
        yield u,targets,torch.isfinite(targets[:,:,0]),rows


def weights(net):
    return {k:v.detach().cpu().half().contiguous() for k,v in net.state_dict().items()}


def center(trace):
    score=trace[:,0]*.35+trace[:,1]*.65
    return np.convolve(score,(.15,.2,.3,.2,.15),mode='same')


def analysis(rows):
    positives=[]
    positions=[]
    exact=[]
    singles=[]
    unstable=[]
    allscores=[]
    labels=[]
    for target,output,tag in rows:
        a=center(output)
        idx=int(a.argmax())
        v=float(a[idx])
        if tag!=PANEL:
            singles.append(v)
        elif target[:,1].sum()>=6:
            positives.append(v)
            positions.append(bool(target[max(0,idx-2):idx+3,1].any()))
            exact.append(bool(target[idx,1]))
        else:
            unstable.append(v)
        allscores.append(a)
        labels.append(target[:,1])
    truth=np.concatenate(labels).astype('d')
    score=np.concatenate(allscores)
    order=np.argsort(-score)
    k=np.cumsum(truth[order])
    ap=float(np.dot(k/(np.arange(len(k))+1),truth[order])/k[-1])
    pos=np.array(positives)
    singles=np.array(singles)
    hits=np.array(positions)
    same=np.array(exact)
    thresholds={}
    for rate in (.01,.005,.002,.001,0.):
        p=float(np.quantile(singles,1.-rate,method='higher'))
        flag=pos>p
        thresholds[str(rate)]=dict(threshold=p,fp=int(np.sum(singles>p)),marked=int(flag.sum()),
            found=int((flag&hits).sum()),strict=int((flag&same).sum()),
            other=int((np.array(unstable)>p).sum()))
    return dict(positiveClips=len(pos),single=len(singles),brief=len(unstable),averagePrecision=ap,
                centerHit=int(hits.sum()),strictCenter=int(same.sum()),points=thresholds)


@torch.no_grad()
def validate(net,valid):
    net.eval()
    results=[]
    for x,y,mask,rows in batches(valid,64):
        a=net(x,mask).sigmoid().cpu().numpy()
        for score,(_,t,tag) in zip(a,rows,strict=True):
            results.append((t,score[:len(t)],tag))
    return analysis(results)


def train(args):
    torch.manual_seed(SEED)
    torch.cuda.manual_seed_all(SEED)
    torch.set_num_threads(3)
    torch.backends.cudnn.benchmark=False
    torch.backends.cudnn.deterministic=True
    rng=random.Random(SEED)
    out=args.output
    out.mkdir(exist_ok=True)
    dataset0,register,stat,feature=dataset(args.work,args.words)
    save(out/'registry.json',register)
    cfg=dict(channels=args.channels,dilations=list(map(int,args.dilations.split(','))))
    model=Concurrency(**cfg).cuda()
    n=sum(p.numel()for p in model.parameters())
    assert n<=340000
    selected=Concurrency(**cfg).cuda()
    opt=torch.optim.AdamW([{'params':[model.mix],'lr':.03},
             {'params':[p for k,p in model.named_parameters()if k!='mix'],'lr':args.lr}],
             weight_decay=.025,betas=(.9,.98))
    steps=math.ceil(len(dataset0['train'])/args.batch)*args.epochs
    schedule=torch.optim.lr_scheduler.OneCycleLR(opt,max_lr=[.034,args.lr],total_steps=steps,pct_start=.12,
                 div_factor=6.,final_div_factor=12.,cycle_momentum=False)
    factors=torch.tensor([2.2,3.,1.],device='cuda')
    scale=torch.tensor([.78,1.,.15],device='cuda')
    start=time.monotonic()
    history=[]
    best=-1.
    print('detector',n,steps,'steps',torch.cuda.get_device_name(),flush=True)
    for epoch in range(1,args.epochs+1):
        model.train()
        loss_sum=0.
        count=0
        for j,(x,y,mask,rows) in enumerate(batches(dataset0['train'],args.batch,rng)):
            opt.zero_grad(set_to_none=True)
            pred=model(x,mask)
            valid=torch.isfinite(y)
            per=F.binary_cross_entropy_with_logits(pred,y.nan_to_num(),reduction='none',pos_weight=factors)
            loss=((per*scale)*valid).sum()/(mask.sum()*1.93)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(model.parameters(),2.,error_if_nonfinite=True)
            opt.step()
            schedule.step()
            count+=len(rows)
            loss_sum+=loss.detach().item()*len(rows)
            if (j+1)%120==0:
                print(epoch,count,round(loss_sum/count,5),round(time.monotonic()-start,1),flush=True)
        blobs=weights(model)
        selected.load_state_dict(blobs,strict=True)
        metrics=validate(selected,dataset0['validation'])
        rates=metrics['points']
        score=metrics['averagePrecision']+.2*metrics['strictCenter']/metrics['positiveClips']
        score+=.4*sum(rates[k]['found']for k in ('0.001','0.005','0.01'))/(3*metrics['positiveClips'])
        history.append(dict(epoch=epoch,loss=loss_sum/count,score=score,validation=metrics))
        elapsed=round(time.monotonic()-start,2)
        best_file=out/'speaker.safetensors'
        if score>best:
            best=score
            chosen=epoch
            save_file(blobs,str(best_file))
        save(out/'train.json',dict(kind='concurrency',selected=chosen,history=history,elapsed=elapsed,
             samples=stat,parameters=n,config=cfg,seed=SEED,train=dict(words=args.words,batch=args.batch,
             epochs=args.epochs,lr=args.lr),layers=feature,targets=fingerprint(load(args.work/PANEL/'manifest.json')),
             registry=digest(out/'registry.json'),weights=digest(best_file),levels=TAPS))
        print('epoch',epoch,'elapsed',elapsed,'best',chosen,'ap',round(metrics['averagePrecision'],5),
              'hit',metrics['strictCenter'],metrics['positiveClips'],'@.5%',rates['0.005'],
              'peakMiB',round(torch.cuda.max_memory_allocated()/2**20),flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--channels',type=int,default=128)
    p.add_argument('--dilations',default='1,2,3')
    p.add_argument('--batch',type=int,default=56)
    p.add_argument('--epochs',type=int,default=14)
    p.add_argument('--lr',type=float,default=.0019)
    p.add_argument('--words',type=int,default=4)
    train(p.parse_args())
