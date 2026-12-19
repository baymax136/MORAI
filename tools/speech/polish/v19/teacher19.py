"""Inspect a fixed Qwen3-ASR transcript. No target or system prompt is supplied.

Identifies alternatives suppressed by the final one-best decoder, and the
audio frames associated with each token. The audio coordinates are hypotheses,
not proof that any particular word was spoken. Score against time-displaced
control masks before offering a candidate. Reuses the loaded Likelihood tensors.
"""
from dataclasses import dataclass
import numpy as np
import torch
from torch.nn import functional as F

# Paired start / center / end clocks from the train-only alignment study.
# Layer and head indices are zero-based. Samples nearest a 1s boundary are
# at slightly different intervals due to the padding of each audio block.
CLOCKS={6:(6,7),11:(2,13),16:(14,),18:(5,),19:(4,5,7),20:(14,15),
        21:(8,9),22:(7,),24:(6,),26:(3,5)}
ROLES=tuple((l,h)for l,heads in CLOCKS.items()for h in heads)
CHANNELS=10
WIDTH=12


@dataclass(frozen=True)
class Evidence:
    tokens:tuple
    ids:np.ndarray
    scores:np.ndarray
    peaks:np.ndarray
    costs:np.ndarray
    entropy:np.ndarray
    frames:int

    @property
    def total(self):
        return float(self.costs.sum())

    def alternatives(self,codec,i):
        return [(codec.piece(int(k)),float(s)) for k,s in zip(self.ids[i],self.scores[i])]

    def clock(self,index,layer,head):
        return self.peaks[index,ROLES.index((layer,head))]


def tick(i):
    return (i//13)*1000+(i%13)*80


class Observe:
    """Retain just three temporal peaks and distribution statistics per clock."""
    def __init__(self,begins,sizes,queries,device):
        self.lengths=torch.tensor(sizes,device=device)
        self.begins=torch.tensor(begins,device=device)
        self.torch_range=torch.arange(max(sizes),device=device)
        self.query_index=torch.arange(max(queries),device=device)[None,:]+self.begins[:,None]
        self.hist=[]
        self.keys=[]
        self.batch=torch.arange(len(sizes),device=device)[:,None]

    def __call__(self,layer,q,k,ofs):
        if layer not in CLOCKS:
            return
        heads=CLOCKS[layer]
        # q=(batch,16,L,128), k=(batch,8,L,128). Grouped-query k maps
        # two heads to one. Only transcript queries and causal keys are read.
        b,h,t,d=q.shape
        positions=self.query_index.clamp_max(t-1)
        rows=torch.stack([q[:,i] for i in heads],2)[self.batch,positions].transpose(1,2)
        keys=torch.stack([k[:,i//2] for i in heads],1)
        score=(rows@keys.transpose(-2,-1)).float()*(128**-.5)
        keep=torch.arange(t,device=q.device)[None,None,None,:]<=positions[:,None,:,None]
        p=score.masked_fill_(~keep,-1e4).softmax(-1)
        z=self.torch_range
        p=p[...,ofs:ofs+len(z)]*(z<self.lengths[:,None])[:,None,None,:]
        mass=p.sum(-1)
        norm=p/mass[...,None].clamp_min(1.e-12)
        center=(norm*z).sum(-1)
        variance=(norm*(z-center[...,None]).square()).sum(-1)
        entropy=-(norm*norm.clamp_min(1.e-20).log()).sum(-1)
        best,idx=p.topk(3)
        view=torch.stack((idx[...,0],best[...,0],idx[...,1],best[...,1],
                          idx[...,2],best[...,2],mass,center,variance.sqrt(),entropy),-1)
        self.hist.append(view)
        self.keys.extend((layer,i)for i in heads)

    def finish(self):
        if tuple(self.keys)!=ROLES:
            raise RuntimeError('Bad Qwen-ASR alignment')
        return torch.cat(self.hist,1).transpose(1,2).contiguous().cpu().numpy()


# Same packed attention and normalization as relisten19.Likelihood.layers.
# Trace defined layers locally instead of changing torch or the live recognizer.
def layers(self,x,clock):
    # Audio-only positions coincide in all three mRoPE sections.
    b,n,d=x.shape
    c,s=self.cos[:n],self.sin[:n]
    def rms(x,weight):
        y=x.float()
        return (y*(y.square().mean(-1,keepdim=True)+1.e-6).rsqrt()).half()*weight
    def heads(x,weight):
        y=rms(x.view(b,n,-1,128).transpose(1,2),weight)
        left,right=y.chunk(2,-1)
        return torch.cat((left*c-right*s,left*s+right*c),-1)
    w=self.weights
    for i in range(28):
        p=f'dec.blocks.{i}.'
        y=rms(x,w[p+'norm_attn.weight'])
        q,k,v=F.linear(y,w[p+'qkv']).split((2048,1024,1024),-1)
        q=heads(q,w[p+'attn.q_norm.weight'])
        k=heads(k,w[p+'attn.k_norm.weight'])
        v=v.view(b,n,8,128).transpose(1,2)
        clock(i,q,k,len(self.tokenizer.begin))
        z=F.scaled_dot_product_attention(q,k,v,is_causal=True,enable_gqa=True)
        x=x+F.linear(z.transpose(1,2).reshape(b,n,d),w[p+'attn.o.weight'])
        y=rms(x,w[p+'norm_ffn.weight'])
        a,y=F.linear(y,w[p+'mlp']).chunk(2,-1)
        x=x+F.linear(F.silu(a)*y,w[p+'ffn.down.weight'])
    return rms(x,w['dec.output_norm.weight'])


@torch.inference_mode()
def inspect(net,frames,transcripts,wide=WIDTH):
    """Return unrounded log likelihoods for all next-token alternatives."""
    if not 1<=len(frames)==len(transcripts)<=12 or not 2<=wide<=64:
        raise ValueError('Bad acoustic comparison')
    table=net.weights['dec.token_embd.weight']
    codec=net.tokenizer
    def embed(ids):
        return table[torch.tensor(ids,dtype=torch.long,device=net.device)]
    start=embed(codec.begin)
    end=embed(codec.cont+codec.zh)
    parts=[]
    rows=[]
    offsets=[]
    for taps,s in zip(frames,transcripts,strict=True):
        idx=codec.encode(s)
        if len(idx)>180 or not 3<=len(taps)<=320:
            raise ValueError('Bad prompt length')
        parts.append(torch.cat([start,net.project(taps),end,embed(idx)]))
        rows.append(idx+[codec.end])
        offsets.append(len(start)+len(taps)+len(end)-1)
    sizes=[len(v)for v in frames]
    clock=Observe(offsets,sizes,[len(r)for r in rows],net.device)
    latent=layers(net,torch.nn.utils.rnn.pad_sequence(parts,batch_first=True),clock)
    y=torch.cat([x[first:first+len(row)]for x,first,row in zip(latent,offsets,rows,strict=True)])
    actual=torch.tensor(sum(rows,[]),device=net.device)
    scores=[]
    choices=[]
    for z,iv in zip(y.split(64),actual.split(64)):
        v=F.linear(z,table).float().log_softmax(-1)
        ls,k=v.topk(wide)
        entropy=-(v*v.exp()).sum(-1)
        scores.append(torch.cat([v.gather(1,iv[:,None]),entropy[:,None],ls],1))
        choices.append(k)
    evidence=torch.cat(scores).cpu().numpy()
    words=torch.cat(choices).int().cpu().numpy()
    ticks=clock.finish()
    if not np.isfinite(evidence).all() or not np.isfinite(ticks).all():
        raise ValueError('Nonfinite alignment')
    pos=0
    out=[]
    for row,ts,n in zip(rows,ticks,sizes,strict=True):
        j=pos+len(row)
        tokens=tuple(codec.piece(k)for k in row[:-1])+('',)
        out.append(Evidence(tokens,words[pos:j],evidence[pos:j,2:],ts[:len(row)],
                            evidence[pos:j,0],evidence[pos:j,1],n))
        pos=j
    return out
