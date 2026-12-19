"""Two linked tasks on frozen multilingual features: local preference and gap width."""
import math
import random
import sys
import time
from pathlib import Path
from collections import Counter, defaultdict
import torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file, save_file
from bundle16 import sha, write, read
from backend16 import graph
from cuda16 import from_graph
from pairs17 import make, SEED, MAX_SPAN


class Judge(nn.Module):
    def __init__(self):
        super().__init__()
        self.project = nn.Linear(2304,192)
        self.nearby = nn.Linear(5*192,160)
        self.utility = nn.Linear(160,1)
        self.seam = nn.Linear(192*3,160)
        self.length = nn.Linear(160,1+MAX_SPAN)
        self.dropout = nn.Dropout(.16)

    def forward(self, pooled):
        a,b,inside,outer = self.dropout(F.gelu(self.project(pooled))).unbind(1)
        span = torch.cat([a,b,a*b,inside,outer],dim=-1)
        quality = self.utility(self.dropout(F.gelu(self.nearby(span)))).squeeze(-1)
        width = self.length(self.dropout(F.gelu(self.seam(torch.cat([a,b,a*b],dim=-1)))))
        return quality.float(), width.float()


@torch.no_grad()
def encode(net, rows, vocab):
    # Cache once, on device. Candidate and source are evaluated symmetrically.
    batches = defaultdict(list)
    for x,y,i,j,k,kind in rows:
        n = (max(len(x),len(y))+13)//12*12
        def ids(s):
            return [2]+[vocab.get(c.lower(),1) for c in s]+[3]+[0]*(n-len(s)-2)
        batches[n].append([ids(x), ids(y), [i, j+1, k+1, int(kind.startswith('asr-'))]+[0]*(n-4)])
    output, labels = [], []
    for length, items in batches.items():
        for mini in torch.tensor(items,device='cuda',dtype=torch.long).split(72):
            x,y,meta = mini.unbind(1)
            ids = torch.cat([x,y])
            _,*states = net(ids)
            b = torch.arange(len(ids),device='cuda')
            a = meta[:,0].repeat(2)
            c = torch.cat([meta[:,1],meta[:,2]])
            l = torch.maximum(a-1,torch.zeros_like(a))
            r = torch.minimum(c+1,(ids!=0).sum(-1)-1)
            t = torch.arange(ids.size(1),device='cuda')[None,:]
            mask = ((t>a[:,None]) & (t<c[:,None])).float()
            mask = (mask / mask.sum(1,keepdim=True).clamp_min(1)).to(states[0].dtype)
            block = []
            for s in states:
                middle = (mask[:,None,:]@s).squeeze(1)
                middle = torch.where(c[:,None]==a[:,None]+1,(s[b,a]+s[b,c])*.5,middle)
                block.append(torch.stack([s[b,a],s[b,c],middle,(s[b,l]+s[b,r])*.5],dim=1))
            pooled = torch.cat(block,-1)
            output.append(torch.stack(pooled.chunk(2),dim=1))
            labels.append(meta[:,:4].clone())
    return torch.cat(output),torch.cat(labels)


def calculate(head, features, labels):
    s, logits = head(features.flatten(0,1).float())
    bad,good = s.reshape(-1,2).unbind(1)
    # Only use a width target when the two anchors are consecutive in the
    # observed draft. In the reverse case it is an intact, no-gap boundary.
    left,end_x,end_y,real = labels.unbind(1)
    empty_x,empty_y = end_x==left+1,end_y==left+1
    width = torch.where(empty_x, end_y-end_x, 0)
    scores = logits.reshape(len(bad),2,-1)[torch.arange(len(bad),device='cuda'),empty_y.long()]
    valid = empty_x|empty_y
    return good-bad, bad, good, scores, valid, width, real


@torch.no_grad()
def evaluate(head, data):
    head.eval()
    stats = Counter()
    for x,y in zip(data[0].split(512),data[1].split(512)):
        margin, _, _, scores, valid, width, real = calculate(head,x,y)
        pred = scores.argmax(-1)
        for mask,tag in [(width>0,'omission'),(width>2,'long'),(valid&(width==0),'extra'),
                         (~valid,'replace'),(real==1,'natural')]:
            stats[tag] += int(mask.sum())
            stats[tag+'Preferred'] += int(((margin>0)&mask).sum())
        stats.update(n=len(x),correct=int((margin>0).sum()),
                     widthExact=int(((pred==width)&(width>0)).sum()),
                     falseGap=int(((pred!=0)&valid&(width==0)).sum()),
                     nll=float(F.softplus(-margin).sum()))
    stats['nll'] /= stats['n']
    stats['score'] = (stats['correct'] + .5*stats['widthExact'] - stats['falseGap']
                      + 4*stats['naturalPreferred'] - .45*stats['nll']*stats['n'])
    return dict(stats)


def train(w, old, adapt=False):
    start = time.monotonic()
    seed = SEED+int(adapt)
    torch.manual_seed(seed)
    torch.set_num_threads(3)
    stage = 'speech17' if adapt else 'general17'
    cfg = read(old/'model/generator.json')
    parent = old/'MORAI-Polish-1.6.safetensors'
    assert cfg['version']=='1.6' and sha(parent)==cfg['checkpoint']
    vocab = read(old/'model/characters.json')
    net = from_graph(*graph(old/'model',cfg),len(vocab))
    head = Judge().cuda()
    if adapt:
        parent = w/'general17.safetensors'
        assert sha(parent)==read(w/'general17.json')['sha256']
        head.load_state_dict(load_file(parent))
    pairs, info = make(w,old,vocab,adapt)
    epochs, batch = (4 if adapt else 9), 256
    metadata = dict(stage=stage,parent=sha(parent),base=cfg['checkpoint'],device=torch.cuda.get_device_name(),
                    torch=torch.__version__,examples=info,batch=batch,epochs=epochs,seed=seed,
                    tuned=sum(t.numel() for t in head.parameters()),trace=[])
    print(metadata,flush=True)
    dev = encode(net,pairs['dev'],vocab)
    training, labels = encode(net,pairs['train'],vocab)
    del net
    torch.cuda.empty_cache()
    opt = torch.optim.AdamW(head.parameters(),fused=True,betas=(.9,.99),weight_decay=.035)
    steps = math.ceil(len(training)/batch)
    top = -math.inf
    for epoch in range(epochs+1):
        if epoch:
            head.train()
            acc = torch.zeros((),device='cuda')
            for i,idx in enumerate(torch.randperm(len(training),device='cuda').split(batch)):
                n = (epoch-1)*steps+i+1
                opt.param_groups[0]['lr'] = (.00011 if adapt else .00064)*min(1,n/48)*(.08+.92*math.cos(.5*math.pi*n/(steps*epochs)))
                opt.zero_grad(set_to_none=True)
                with torch.autocast(device_type='cuda',dtype=torch.bfloat16):
                    margin,bad,good,score,valid,width,real = calculate(head,training[idx],labels[idx])
                # Soft labels reduce overconfidence on plausible alternative wordings.
                rank = F.softplus(-margin)+.025*margin
                center = F.softplus(bad)+F.softplus(-good)
                reconstruction = F.cross_entropy(score,width,reduction='none',label_smoothing=.035)
                loss = ((rank+.11*center)*(1+.7*real)).mean()+.45*(reconstruction*valid).mean()
                loss.backward()
                torch.nn.utils.clip_grad_norm_(head.parameters(),2,error_if_nonfinite=True)
                opt.step()
                acc += loss.detach()
        row=evaluate(head,dev)
        row.update(epoch=epoch,elapsed=round(time.monotonic()-start,2),loss=float(acc)/steps if epoch else None)
        metadata['trace'].append(row)
        print(row,flush=True)
        if row['score']>top:
            top = row['score']
            path = w/(stage+'.safetensors')
            save_file({k:v.detach().cpu() for k,v in head.state_dict().items()},str(path))
            metadata.update(selected=epoch,sha256=sha(path))
        metadata['peakBytes'] = torch.cuda.max_memory_allocated()
        write(w/(stage+'.json'),metadata)


if __name__ == '__main__':
    train(Path(sys.argv[1]),Path(sys.argv[2]),'--asr' in sys.argv)

