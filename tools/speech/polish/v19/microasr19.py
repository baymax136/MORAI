"""Batched, unprompted Qwen3-ASR rereads on short acoustic windows.

This path shares the exact decoder parameters with relisten19. The only
inputs are local audio encoder frames and a length bound. Neither the
draft, a proposed word nor any user dictionary is passed to the recognizer.
The K/V store and decoded pieces are scoped to this call.
"""
from dataclasses import dataclass
import torch
from torch.nn import functional as F


@dataclass(frozen=True)
class Heard:
    text:str
    ids:tuple
    logp:tuple
    finished:bool


def _run(net,x,positions,cache,offset,mask):
    b,n,d=x.shape
    c=net.cos[positions][:,None]
    s=net.sin[positions][:,None]
    def rms(z,weight):
        a=z.float()
        return (a*(a.square().mean(-1,keepdim=True)+1.e-6).rsqrt()).half()*weight
    def heads(z,weight):
        a=rms(z.view(b,n,-1,128).transpose(1,2),weight)
        left,right=a.chunk(2,-1)
        return torch.cat((left*c-right*s,left*s+right*c),-1)
    w=net.weights
    for i in range(28):
        prefix=f'dec.blocks.{i}.'
        y=rms(x,w[prefix+'norm_attn.weight'])
        q,k,v=F.linear(y,w[prefix+'qkv']).split((2048,1024,1024),-1)
        q=heads(q,w[prefix+'attn.q_norm.weight'])
        k=heads(k,w[prefix+'attn.k_norm.weight'])
        v=v.view(b,n,8,128).transpose(1,2)
        kk,vv=cache[i]
        kk[:,:,offset:offset+n].copy_(k)
        vv[:,:,offset:offset+n].copy_(v)
        if offset:
            k,v=kk[:,:,:offset+n],vv[:,:,:offset+n]
        z=F.scaled_dot_product_attention(q,k,v,attn_mask=mask,is_causal=not offset,enable_gqa=True)
        x=x+F.linear(z.transpose(1,2).reshape(b,n,d),w[prefix+'attn.o.weight'])
        y=rms(x,w[prefix+'norm_ffn.weight'])
        a,y=F.linear(y,w[prefix+'mlp']).chunk(2,-1)
        x=x+F.linear(F.silu(a)*y,w[prefix+'ffn.down.weight'])
    return rms(x,w['dec.output_norm.weight'])


@torch.inference_mode()
def read(net,frames,limit=22):
    b=len(frames)
    if (not 1<=b<=16 or not 3<=limit<=64 or
            any(not 3<=len(a)<=164 for a in frames) or sum(map(len,frames))>1500):
        raise ValueError('Invalid local ASR batch')
    codec=net.tokenizer
    table=net.weights['dec.token_embd.weight']
    device=table.device
    def embed(items):
        return table[torch.tensor(items,device=device,dtype=torch.long)]
    left=embed(codec.begin)
    right=embed(codec.cont+codec.zh)
    turns=[torch.cat((left,net.project(f),right)) for f in frames]
    sizes=torch.tensor([len(v)for v in turns],device=device)
    x=torch.nn.utils.rnn.pad_sequence(turns,batch_first=True)
    width=x.shape[1]
    block=torch.empty((28,2,b,8,width+limit,128),device=device,dtype=table.dtype)
    positions=torch.arange(width,device=device)[None,:].expand(b,-1)
    state=_run(net,x,positions,block,0,None)
    idx=torch.arange(b,device=device)
    hidden=state[idx,sizes-1]
    # Padding occupies the unused right edge of each prompt slot. Mask
    # just this gap in every incremental query. Positions always count
    # actual prompt frames, independently of the longest clip.
    col=torch.arange(width+limit,device=device)
    ok=((col[None,:]<sizes[:,None])|(col[None,:]>=width))[:,None,None,:]
    done=torch.zeros((b,),device=device,dtype=torch.bool)
    answers=[]
    scores=[]
    for i in range(limit):
        logits=F.linear(hidden,table).float()
        z,k=logits.max(dim=-1)
        answers.append(k)
        scores.append(z-logits.logsumexp(-1))
        done|=k>=151643
        if (i+1)==limit or (i%3==2 and bool(done.all())):
            break
        word=torch.where(done,codec.end,k)
        hidden=_run(net,table[word][:,None],(sizes+i)[:,None],block,width+i,ok[:,:,:,:width+i+1])[:,0]
    best=torch.stack(answers,dim=1).cpu().tolist()
    probs=torch.stack(scores,dim=1)
    if not torch.isfinite(probs).all():
        raise ValueError('Invalid ASR scores')
    out=[]
    for ids,values in zip(best,probs.cpu().tolist(),strict=True):
        n=next((j for j,v in enumerate(ids)if v>=151643),len(ids))
        finished=n<len(ids) and ids[n]==codec.end
        pieces=''.join(codec.tokens[v] for v in ids[:n])
        t=bytes(codec.decode[c] for c in pieces).decode('utf8','replace')
        out.append(Heard(t,tuple(ids[:n]),tuple(values[:n+int(finished)]),finished))
    return out

