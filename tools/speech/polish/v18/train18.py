"""Move 40 units from the boundary classifier to a contextual judge, in place."""
from collections import Counter,defaultdict
from pathlib import Path
import json, math, random, re, sys, time
import torch
import torch.nn.functional as F
from torch import nn
from safetensors.torch import load_file, save_file
from phonetic13 import Index
from bundle16 import sha,read,write
from corpus15 import h
from backend16 import graph
from cuda16 import from_graph

SEED=181226
KEEP=152
TASKS=('gap','splice','revision','phone')
N=192-KEEP


def examples(work,root):
    rng=random.Random(SEED)
    idx=Index(root/'model/readings.gz')
    variants=defaultdict(list)
    raw=read(work/'speech-train.json')+[x.split('\t')[2] for x in (work/'mt5/train.tsv').read_text('utf8').splitlines()]
    text={}
    for x in raw:
        x=re.sub(r'\s','',x)
        if 8<=len(x)<=72:
            text.setdefault(h(x),x)
    split=lambda key:'dev' if int(key[:6],16)%12==0 else 'train'
    for c,n in Counter(''.join(x for k,x in text.items() if split(k)=='train')).most_common():
        if c in idx.p and n>=3:
            variants[idx.p[c][0]].append(c)
    generator={k:[] for k in ('train','dev')}
    register={k:set() for k in generator}
    def pair(t,x,i,n,y,j,m):
        if x==y or max(len(x),len(y))>91 or min(len(x),len(y))<5:
            return
        keys={h(x),h(y)}
        if keys & register['dev' if side=='train' else 'train']:
            return
        register[side].update(keys)
        generator[side].extend(((x,i,i+n,t,1),(y,j,j+m,t,0)))

    # Split at the level of unperturbed utterances before any corruption.
    for key,s in sorted(text.items()):
        side=split(key)
        spans=[(i,j) for i in range(1,len(s)-2)
               for j in range(i+2,min(i+10,len(s)))
               if re.fullmatch('[一-鿿]+',s[i:j]) and not re.search('[第零一两三四五六七八九十百千万亿]',s[i:j])]
        if not spans:
            continue
        for k in range(2):
            i,j=rng.choice(spans)
            p,q=s[:i],s[j:]
            a,b=1,rng.randint(1,min(2,j-i-1))
            if j-i<4:
                p,q=s[:i-1],s[j+1:]
                a=b=1
                i,j=i-1,j+1
            token=s[i:j]
            if k and len(token)+len(s)<76:
                lead=rng.choice(('前面提过','先看','我想问一下','这里说的是','接下来讲'))
                p=lead+token+'。'+p
            shortened=token[:a]+token[-b:]
            pair(0,p+token+q,len(p),len(token),p+shortened+q,len(p),len(shortened))
        slots=[i for i,c in enumerate(s) if c in idx.p and len(variants[idx.p[c][0]])>1]
        if slots:
            for i in rng.sample(slots,min(2,len(slots))):
                c=rng.choice([t for t in variants[idx.p[s[i]][0]][:32] if t!=s[i]])
                pair(3,s,i,1,s[:i]+c+s[i+1:],i,1)
        # Correctly relocated prefix / object vs duplicated or dropped context.
        for k in range(2):
            i,j=rng.choice(spans)
            prefix,token,tail=s[:i],s[i:j],s[j:]
            step=rng.choice((-3,-2,-1,1,2,3))
            start=max(0,min(len(s),i+step))
            if not k:
                pair(1,s,i,j-i,s[:start]+token+tail,start,j-i)
            else:
                end=max(0,min(len(s),j+step))
                pair(1,s,i,j-i,prefix+token+s[end:],i,j-i)
        # Balanced same-marker examples, including quotes, reports and conditions.
        i,j=rng.choice(spans)
        new=s[i:j]
        other=s[max(0,i-4):i]
        if len(other)<2:
            other=s[-4:]
        cue=rng.choice(('我说反了','不对','我记岔了','啊不','哦不是','说错了','我改口','哦不对','等一下','算了','口误','我弄错了','应该是','换成','更正一下'))
        a=s[:i]+other+'，'
        b='，'+new+s[j:]
        intro=rng.choice(('原话是','他说','重复一遍','请照抄','如果','假如','他问','你刚说','我没说','听到有人喊'))
        end=rng.choice(('吗？','，两个都留。','，我没确定。','，不要改。','，两个都要。','，这句话要原样记。'))
        old=a+cue+b
        bad=rng.choice((intro+old,old+end,a+cue+'的话'+b,a+cue+'吗？'+b,a+cue+'的是'+new+'，不是'+other))
        pair(2,old,len(a),len(cue),bad,bad.index(cue),len(cue))
    assert not register['train']&register['dev']
    write(work/'registry18.json',{k:sorted(v) for k,v in register.items()})
    return generator


def prior(params,z):
    a,b=z[:,:-1],z[:,1:]
    raw=torch.cat([a,b,a*b],-1)
    return F.gelu(F.linear(raw,params['join.weight'],params['join.bias']),approximate='tanh')


@torch.no_grad()
def encode(net,params,examples,vocab):
    buckets=defaultdict(list)
    for x,i,j,t,y in examples:
        ids=[2]+[vocab.get(c.lower(),1) for c in x]+[3]
        assert 0<=i<j<=len(x)
        n=((len(ids)+7)//8)*8
        buckets[n].append((ids+[0]*(n-len(ids)),(i,j,t,y)))
    samples,teacher=[],[]
    for n,items in sorted(buckets.items()):
        for start in range(0,len(items),64):
            ids,meta=zip(*items[start:start+64])
            ids=torch.tensor(ids,device='cuda')
            m=torch.tensor(meta,device='cuda')
            _,*states=net(ids)
            z=F.gelu(F.linear(torch.cat(states,-1).float(),params['reduction.weight'],params['reduction.bias']),approximate='tanh')
            a,b=m[:,0],m[:,1]+1
            batch=torch.arange(len(a),device='cuda')
            u=torch.arange(n,device='cuda')[None,:]
            mask=((u>a[:,None])&(u<b[:,None])).float()
            mid=(mask[:,None,:]@z).squeeze(1)/mask.sum(-1,keepdim=True)
            features=torch.cat([z[batch,a],z[batch,b],mid],-1)
            samples.append((features,m[:,2],m[:,3].float()))
            # Teacher operates on every boundary in a sample of each length bucket.
            if start%512==0:
                teacher.append(prior(params,z)[ids[:,1:]!=0])
    return tuple(torch.cat(items) for items in zip(*samples)),torch.cat(teacher)


def compress(params,train,dev):
    mat=torch.cat([params['intent.weight'],params['width.weight']],0)
    bias=torch.cat([params['intent.bias'],params['width.bias']])
    train=train.float()
    importance=train.std(0)*mat.norm(dim=0)
    order=importance.argsort(descending=True)
    keep=order[:KEEP]
    def design(inputs):
        return torch.cat([inputs[:,keep],torch.ones_like(inputs[:,:1])],-1)
    x=design(train).double()
    y=F.linear(train,mat,bias).double()
    ridge=torch.eye(x.shape[-1],device='cuda',dtype=torch.float64)*.01
    w=torch.linalg.solve(x.T@x+ridge,x.T@y).float().half().float()
    assert w.isfinite().all()
    ref=F.linear(dev,mat,bias)
    estimate=design(dev)@w
    result=dict(n=len(ref),intentMAE=float((ref[:,0]-estimate[:,0]).abs().mean()),
                strongAgreement=float(((ref[:,0]>2)==(estimate[:,0]>2)).float().mean()),
                widthAgreement=float((ref[:,1:].argmax(1)==estimate[:,1:].argmax(1)).float().mean()))
    for k in ('join.weight','join.bias'):
        params[k][:KEEP]=params[k][keep].clone()
    for i,k in ((slice(0,1),'intent'),(slice(1,4),'width')):
        params[k+'.weight'][:,:KEEP]=w[:-1,i].T
        params[k+'.bias']=w[-1,i]
    return result


def train(work,base):
    started=time.perf_counter()
    torch.manual_seed(SEED)
    torch.set_num_threads(3)
    cfg=read(base/'model/generator.json')
    parent=base/'MORAI-Polish-1.7-text.safetensors'
    assert sha(parent)==cfg['checkpoint']
    params={k:v.float().cuda() for k,v in load_file(parent).items()}
    vocab=read(base/'model/characters.json')
    data=examples(work,base)
    counts={k:dict(Counter(TASKS[r[3]] for r in v)) for k,v in data.items()}
    print('training',counts,flush=True)
    net=from_graph(*graph(base/'model',cfg),len(vocab))
    dev,validation=encode(net,params,data['dev'],vocab)
    train_set,observations=encode(net,params,data['train'],vocab)
    del net
    fit=compress(params,observations,validation)
    print('distillation',fit,flush=True)
    model=nn.Sequential(nn.Linear(768,N),nn.GELU(approximate='tanh'),nn.Dropout(.15),nn.Linear(N,4,bias=False)).cuda()
    opt=torch.optim.AdamW(model.parameters(),lr=.002,weight_decay=.03,fused=True)
    def logits(x,t):
        return model(x).gather(1,t[:,None]).squeeze(1)
    x,t,y=train_set
    dx,dt,dy=dev
    history=[]
    best=math.inf
    for epoch in range(13):
        if epoch:
            model.train()
            opt.param_groups[0]['lr']=.002*(.1+.9*math.cos((epoch-1)/12*math.pi/2))
            for k in torch.randperm(len(x),device='cuda').split(384):
                opt.zero_grad(set_to_none=True)
                loss=F.binary_cross_entropy_with_logits(logits(x[k],t[k]),y[k])
                loss.backward()
                torch.nn.utils.clip_grad_norm_(model.parameters(),1.5,error_if_nonfinite=True)
                opt.step()
        model.eval()
        with torch.no_grad():
            pred=logits(dx,dt)
            loss=F.binary_cross_entropy_with_logits(pred,dy,reduction='none')
            acc={name:round(float(((pred[dt==i]>0)==dy[dt==i]).float().mean()),5) for i,name in enumerate(TASKS)}
            value=float(loss.mean())
            history.append(dict(epoch=epoch,loss=value,accuracy=acc))
            print(epoch,round(value,4),acc,flush=True)
            if value<best:
                best=value
                choice=epoch
                params['join.weight'][KEEP:]=model[0].weight.detach()
                params['join.bias'][KEEP:]=model[0].bias.detach()
                params['intent.weight'][:,KEEP:]=model[-1].weight[:1].detach()
                params['width.weight'][:,KEEP:]=model[-1].weight[1:].detach()
                path=work/'head18.safetensors'
                save_file({k:v.half().contiguous().cpu() for k,v in params.items()},str(path))
    assert path.stat().st_size==parent.stat().st_size
    stats=dict(device=torch.cuda.get_device_name(),torch=torch.__version__,seed=SEED,parent=sha(parent),weights=sha(path),
               history=history,examples=counts,selected=choice,distillation=fit,kept=KEEP,judge=N,
               tuned=N*(768+1+4),parameters=sum(v.numel() for v in params.values()),registry=sha(work/'registry18.json'),
               peakBytes=torch.cuda.max_memory_allocated(),elapsed=round(time.perf_counter()-started,2))
    write(work/'train18.json',stats)
    print(stats['weights'],stats['elapsed'],flush=True)


if __name__=='__main__':
    train(*map(Path,sys.argv[1:]))

