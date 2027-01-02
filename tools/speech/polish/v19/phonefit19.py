"""Fit early-layer syllable and character verification, with transcript-free inference."""
from pathlib import Path
from collections import Counter
import torch
from torch.nn import functional as F
from safetensors.torch import save_file,load_file
import argparse,random,time,math
from field19 import save,load,fingerprint,digest
from phoneread19 import Early,CONFIG,LEVELS
from train_ctc19 import codes
from score17 import align

SEED=19021137


def source(folder):
    info=load(folder/'index.json')
    for name,sha in info['files'].items():
        if digest(folder/name)!=sha:raise ValueError('Inconsistent feature file')
    proof=info['proof']
    labels=load(folder/'labels.json')
    symbols=labels['symbols']
    assert len(symbols)+2==CONFIG['characters']
    assert fingerprint(symbols)==proof['symbols'] and labels['splits'].keys()=={'train','validation'}
    assert fingerprint(labels['splits'])==proof['folds'] and tuple(proof['layers'])==LEVELS
    assert not any(proof['intersections'].values())
    n=proof['total']*len(LEVELS)
    q=torch.from_file(str(folder/'layers.q8'),size=n*1024,dtype=torch.int8).view(-1,len(LEVELS)*1024)
    a=torch.from_file(str(folder/'gains.f16'),size=n,dtype=torch.float16).view(-1,len(LEVELS),1)
    return q,a,labels['splits'],info


def batches(q,a,rows,n,rng=None):
    order=list(range(len(rows)))
    if rng:rng.shuffle(order)
    order.sort(key=lambda i:rows[i][2]//(22 if rng else 1))
    groups=[order[k:k+n]for k in range(0,len(order),n)]
    if rng:rng.shuffle(groups)
    for ids in groups:
        data=[rows[j]for j in ids]
        lens=[z[2]for z in data]
        nchar=[len(z[3])for z in data]
        b,f=len(ids),max(lens)
        mask=torch.arange(f)[None,:]<torch.tensor(lens)[:,None]
        frames=(torch.tensor([v[1]for v in data])[:,None]+torch.arange(f)[None,:]).masked_fill_(~mask,0).flatten()
        labels=torch.zeros((b,2,max(nchar)),dtype=torch.long)
        for j,row in enumerate(data):
            labels[j,:,:nchar[j]]=torch.tensor(row[3:5])
        labels=labels.cuda()
        x=q.index_select(0,frames).cuda(non_blocking=True)
        x=x.view(-1,len(LEVELS),1024)*a.index_select(0,frames).cuda(non_blocking=True)
        yield x.view(b,f,len(LEVELS),1024),mask.cuda(),labels,lens,nchar,data


def score(out,y,lens,sizes):
    return F.ctc_loss(out.log_softmax(-1).transpose(0,1),y.contiguous(),lens,sizes,
                      reduction='mean',zero_infinity=False)


def validate(model,q,a,rows):
    model.eval()
    counts=Counter()
    sums=[0.,0.]
    with torch.inference_mode():
        for x,mask,y,lens,sizes,block in batches(q,a,rows,56):
            scores=model(x,mask)
            for level,(logits,gold) in enumerate(zip(scores,y.unbind(1))):
                sums[level]+=float(score(logits,gold,lens,sizes))*len(block)
                for k,(row,ids)in enumerate(zip(block,logits.argmax(-1).cpu().tolist())):
                    name,off,n,p,g,lost=row
                    ref=(p,g)[level]
                    out=codes(ids[:n])
                    dist,matched,added=align(tuple(ref),tuple(out))
                    prefix=('p','g')[level]
                    counts[prefix+'distance']+=dist
                    counts[prefix+'extra']+=sum(added)
                    counts[prefix+'deleted']+=sum(z==-1 for z in matched)
                    counts[prefix+'chars']+=len(ref)
                    counts[prefix+'known']+=sum(level==0 or t>1 for t in ref)
                    counts[prefix+'total/'+name]+=len(ref)
                    counts[prefix+'err/'+name]+=dist
                    for i in lost:
                        if level and ref[i]==1:continue
                        counts[prefix+'lost']+=1
                        if matched[i]>-1 and out[matched[i]]==ref[i]:counts[prefix+'correct']+=1
    details={}
    for name,total in zip(('p','g'),sums):
        details[name]=dict(loss=round(total/len(rows),6),
                per=round(counts[name+'distance']/counts[name+'chars'],6),
                missed=counts[name+'deleted'],inserts=counts[name+'extra'],units=counts[name+'chars'],
                known=counts[name+'known'],dropped=counts[name+'lost'],recovered=counts[name+'correct'],
                panels={key.split('/')[-1]:round(counts[name+'err/'+key.split('/')[-1]]/v,6)
                      for key,v in counts.items()if key.startswith(name+'total/')})
    return details


def fit(args):
    t0=time.monotonic()
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.35)
    torch.backends.cuda.matmul.allow_tf32=True
    torch.manual_seed(SEED)
    rng=random.Random(SEED)
    q,a,rows,bank=source(args.root)
    print('features',q.shape,torch.cuda.get_device_name(),flush=True)
    head=Early(**CONFIG).cuda()
    base=None
    if args.initial:
        head.load_state_dict(load_file(str(args.initial)))
        base=digest(args.initial)
    folder=args.out
    folder.mkdir()
    opt=torch.optim.AdamW(head.parameters(),lr=args.lr,weight_decay=.037,fused=True)
    count=math.ceil(len(rows['train'])/args.batch)
    nparam=sum(v.numel()for v in head.parameters())
    history=[]
    best=1.e8
    for epoch in range(1,args.epochs+1):
        head.train()
        total=torch.zeros((),device='cuda')
        for k,(x,mask,y,lens,sizes,pack)in enumerate(batches(q,a,rows['train'],args.batch,rng)):
            phase=(epoch-1+k/count)
            prop=max(0.,(phase-.36)/(args.epochs-.36))
            opt.param_groups[0]['lr']=args.lr*min(1.,.16+phase/.36)*(.055+.945*.5*(1+math.cos(math.pi*prop)))
            opt.zero_grad(set_to_none=True)
            with torch.autocast('cuda',dtype=torch.bfloat16):
                phon,glyph=head(x,mask)
            loss=score(phon,y[:,0],lens,sizes)+args.weight*score(glyph,y[:,1],lens,sizes)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(head.parameters(),3.)
            opt.step()
            total+=loss.detach()*len(pack)
            if k%180==0 and epoch==1:print('batch',k,round(float(loss.detach()),4),round(time.monotonic()-t0,2),flush=True)
        check=validate(head,q,a,rows['validation'])
        tr=round(float(total)/len(rows['train']),6)
        history.append(dict(epoch=epoch,train=tr,validation=check))
        p=check['p'];g=check['g']
        metric=.47*p['loss']+.23*g['loss']+p['per']+.4*g['per']
        metric-=.25*p['recovered']/p['dropped']+.18*g['recovered']/g['dropped']
        if not math.isfinite(metric+tr):raise ArithmeticError('Divergent CTC')
        if metric<best:
            best=metric
            selected=epoch
            path=folder/'early.safetensors'
            save_file({k:v.half().cpu().contiguous()for k,v in head.state_dict().items()},str(path))
        elapsed=round(time.monotonic()-t0,2)
        print('epoch',epoch,tr,check['p'],check['g'],selected,elapsed,flush=True)
        fields=('phoneread19','phonebank19','phonefit19','train_ctc19')
        meta=dict(epochs=args.epochs,initial=base,learningRate=args.lr,weight=args.weight,seed=SEED,
             device=torch.cuda.get_device_name(),torch=torch.__version__,parameters=nparam,config=CONFIG,
             history=history,selected=selected,weights=digest(path),source=bank,batch=args.batch,
             code={k:digest(Path(__file__).with_name(k+'.py'))for k in fields},
             seconds=elapsed,peakBytes=torch.cuda.max_memory_allocated())
        save(folder/'train.json',meta)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    parser=argparse.ArgumentParser()
    parser.add_argument('root',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--epochs',type=int,default=14)
    parser.add_argument('--batch',type=int,default=48)
    parser.add_argument('--weight',type=float,default=.62)
    parser.add_argument('--lr',type=float,default=.0026)
    parser.add_argument('--initial',type=Path)
    fit(parser.parse_args())

