"""Optional acoustic attribution with the existing frozen Qwen3-ASR weights.

The native decoder still supplies every competing string. At no point is the
draft put in the ASR prompt. This evaluator only scores specified continuations,
in paired runs with and without the short acoustic interval being tested.
"""
from pathlib import Path
import math,re,struct
import numpy as np
import torch
from torch.nn import functional as F
from audio18 import verified,MODEL,WEIGHTS
from encoder19 import unpack

_CHUNKS=re.compile(r"""(?i:'s|'t|'re|'ve|'m|'ll|'d)|[^\r\n\w\d]?[^\W\d_]+|\d| ?[^\s\w]+[\r\n]*|\s*[\r\n]+|\s+(?!\S)|\s+""")


def load_index(f):
    def val(fmt):
        return struct.unpack('<'+fmt,f.read(struct.calcsize('<'+fmt)))[0]
    def string():
        n=val('Q')
        if n>1048576:
            raise ValueError('Invalid GGUF field')
        return f.read(n).decode('utf8')
    def read(t):
        if t==8:
            return string()
        if t==9:
            typ,n=val('I'),val('Q')
            if n>250000:
                raise ValueError('Invalid metadata')
            return [read(typ) for _ in range(n)]
        return val(('B','b','H','h','I','i','f','?',None,None,'Q','q','d')[t])
    if f.read(4)!=b'GGUF' or (val('I'),val('Q'),val('Q'))!=(3,709,72):
        raise ValueError('Not the pinned GGUF')
    meta={}
    for _ in range(72):
        key=string()
        z=read(val('I'))
        if key in ('tokenizer.ggml.tokens','tokenizer.ggml.merges'):
            meta[key]=z
    weights={}
    for _ in range(709):
        key=string()
        shape=tuple(reversed([val('Q') for _ in range(val('I'))]))
        typ,offset=val('I'),val('Q')
        if key.startswith(('dec.','enc.ln_post','enc.proj')):
            weights[key]=(shape,typ,offset)
    if len(weights)!=316:
        raise ValueError('Bad decoder layout')
    return meta,weights,((f.tell()+31)//32)*32


def q6(blob):
    # ggml block_q6_K: 128 bytes low, 64 high, 16 signed scales, one fp16 factor.
    b=blob.reshape(-1,210)
    gain=b[:,208:].view(torch.float16).float()*b[:,192:208].view(torch.int8)
    low=b[:,:128].reshape(-1,2,2,32)
    low=torch.cat((low&15,low>>4),2)
    high=b[:,128:192].reshape(-1,2,1,32)
    step=torch.arange(0,8,2,dtype=torch.uint8,device=b.device).view(1,1,4,1)
    high=((high>>step)&3)<<4
    values=(low|high).reshape(-1,16,16).float()-32
    return (gain[:,:,None]*values).flatten()


class Codec:
    def __init__(self,meta):
        self.tokens=meta['tokenizer.ggml.tokens']
        self.id={token:i for i,token in enumerate(self.tokens)}
        self.rank={tuple(z.split(' ',1)):i for i,z in enumerate(meta['tokenizer.ggml.merges'])}
        printable=set(range(33,127))|set(range(161,173))|set(range(174,256))
        extra=iter(range(256,512))
        self.table={i:chr(i if i in printable else next(extra)) for i in range(256)}
        self.decode={v:k for k,v in self.table.items()}
        self.begin=[self.id[z] for z in ('<|im_start|>','system','Ċ','<|im_end|>','Ċ',
                    '<|im_start|>','user','Ċ','<|audio_start|>')]
        self.cont=[self.id[z] for z in ('<|audio_end|>','<|im_end|>','Ċ','<|im_start|>','assistant','Ċ')]
        self.zh=self.encode('language Chinese')+[self.id['<asr_text>']]
        self.end=self.id['<|im_end|>']
        if len(self.tokens)!=151936 or self.end!=151645:
            raise ValueError('Invalid Qwen-ASR vocabulary')

    def encode(self,s):
        ids=[]
        if not isinstance(s,str) or len(s)>520:
            raise ValueError('Expected a short transcript')
        pieces=_CHUNKS.findall(s)
        if ''.join(pieces)!=s:
            raise ValueError('Unsupported text input')
        for group in pieces:
            units=[self.table[i] for i in group.encode('utf8')]
            while len(units)>1:
                best,k=min((self.rank.get(p,1<<30),i) for i,p in enumerate(zip(units,units[1:])))
                if best>=1<<30:
                    break
                units[k:k+2]=[units[k]+units[k+1]]
            ids.extend(self.id[z] for z in units)
        return ids

    def piece(self,k):
        token=self.tokens[k]
        if k>=151643:
            return token
        return bytes(self.decode[v] for v in token).decode('utf8','replace')


def weight(file,offset,shape,typ,device):
    size,step={0:(1,4),8:(32,34),13:(256,176),14:(256,210)}[typ]
    file.seek(offset)
    n=math.prod(shape)
    if n%size:
        raise ValueError('Invalid tensor')
    out=torch.empty(n,dtype=torch.float16,device=device)
    for i in range(0,n,4194304):
        length=min(4194304,n-i)
        block=torch.frombuffer(bytearray(file.read(length//size*step)),dtype=torch.uint8).to(device)
        raw=q6(block) if typ==14 else unpack(block,(length,),typ)
        out[i:i+length].copy_(raw)
    return out.view(shape)


class Likelihood:
    """Tensor sharing is in storage. This on-demand CUDA view holds no independent weights."""
    @torch.inference_mode()
    def __init__(self,models,device='cuda'):
        self.device=device
        file=verified(Path(models),MODEL,WEIGHTS)
        self.weights={}
        w=self.weights
        with file.open('rb') as f:
            meta,tensors,start=load_index(f)
            self.tokenizer=Codec(meta)
            for name,(shape,typ,offset) in tensors.items():
                w[name]=weight(f,offset+start,shape,typ,device)
        for i in range(28):
            root=f'dec.blocks.{i}.'
            w[root+'qkv']=torch.cat([w.pop(root+'attn.'+k+'.weight') for k in 'qkv'])
            w[root+'mlp']=torch.cat([w.pop(root+'ffn.'+k+'.weight') for k in ('gate','up')])
        theta=1e6**(-torch.arange(64,device=device,dtype=torch.float)/64.)
        angle=torch.arange(640,device=device)[:,None]*theta
        self.cos=angle.cos().half()
        self.sin=angle.sin().half()

    def project(self,features):
        w=self.weights
        y=features[:,-1].half()*w['enc.ln_post.weight']+w['enc.ln_post.bias']
        y=F.gelu(F.linear(y,w['enc.proj1.weight'],w['enc.proj1.bias']))
        return F.linear(y,w['enc.proj2.weight'],w['enc.proj2.bias'])

    def layers(self,x):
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
            z=F.scaled_dot_product_attention(q,k,v,is_causal=True,enable_gqa=True)
            x=x+F.linear(z.transpose(1,2).reshape(b,n,d),w[p+'attn.o.weight'])
            y=rms(x,w[p+'norm_ffn.weight'])
            a,y=F.linear(y,w[p+'mlp']).chunk(2,-1)
            x=x+F.linear(F.silu(a)*y,w[p+'ffn.down.weight'])
        return rms(x,w['dec.output_norm.weight'])

    @torch.inference_mode()
    def evaluate(self,frames,transcripts,detail=False):
        if not 1<=len(frames)==len(transcripts)<=12:
            raise ValueError('Invalid paired comparison')
        w=self.weights['dec.token_embd.weight']
        codec=self.tokenizer
        seq=[]
        parts=[]
        offsets=[]
        def embed(ids):
            return w[torch.tensor(ids,dtype=torch.long,device=self.device)]
        begin=embed(codec.begin)
        end=embed(codec.cont+codec.zh)
        for features,x in zip(frames,transcripts):
            ids=codec.encode(x)
            y=self.project(features)
            if len(ids)>180 or not 1<=len(y)<=320:
                raise ValueError('Unexpected utterance or text length')
            parts.append(torch.cat((begin,y,end,embed(ids))))
            offsets.append(len(begin)+len(y)+len(end)-1)
            seq.append(ids+[codec.end])
        state=self.layers(torch.nn.utils.rnn.pad_sequence(parts,batch_first=True))
        encoded=torch.cat([h[o:o+len(z)] for h,o,z in zip(state,offsets,seq)])
        ids=torch.tensor(sum(seq,[]),device=self.device)
        logp=[]
        tops=[]
        for y,rows in zip(encoded.split(64),ids.split(64)):
            z=F.linear(y,w).float().log_softmax(-1)
            logp.append(z.gather(1,rows[:,None])[:,0])
            if detail:
                tops.append(z.argmax(-1))
        scores=torch.cat(logp).cpu().numpy()
        if not np.isfinite(scores).all():
            raise ValueError('Invalid ASR scores')
        peak=torch.cat(tops).cpu().tolist() if detail else []
        results=[]
        cursor=0
        for z in seq:
            p=scores[cursor:cursor+len(z)]
            if detail:
                results.append((float(p.sum()),[(codec.piece(a),codec.piece(b),round(float(v),2))
                    for a,b,v in zip(z,peak[cursor:cursor+len(z)],p)]))
            else:
                results.append(float(p.sum()))
            cursor+=len(z)
        return results

def mute(raw,start,end):
    """Leave duration and context intact, with a short taper to avoid a click."""
    x=np.frombuffer(raw,dtype='<i2').copy()
    a,b=max(0,16*int(start)),min(len(x),16*int(end))
    if b-a<480:
        raise ValueError('Attribution interval too short')
    width=min(256,(b-a)//4)
    taper=np.linspace(1.,0.,width)
    x[a:a+width]=(taper*x[a:a+width]).astype('<i2')
    x[a+width:b-width]=0
    x[b-width:b]=(taper[::-1]*x[b-width:b]).astype('<i2')
    return x.tobytes()


def compare(net,extract,pcm,x,y,start,end):
    """Paired decoding under original, speed shifts and two acoustic ablations."""
    from audio18 import views
    if not 80<=end-start<=6000 or max(len(x),len(y))>150:
        return
    if any(len(net.tokenizer.encode(z))>175 for z in (x,y)):
        return
    shift=min(36,(end-start)//5)
    clips=[*views(pcm),mute(pcm,start,end),mute(pcm,start+shift,end-shift)]
    frames=extract.batch(clips)
    scores=net.evaluate([z for z in frames for _ in range(2)],[x,y]*len(frames))
    return [round(b-a,3) for a,b in zip(scores[::2],scores[1::2])]


def contrast(net,extract,pcm,x,y,start,end,neutral,*,extended=False):
    """Paired evidence under the original and five shifted time bases."""
    from phase19 import audio_views,PHASES,ORIGINAL
    if not 80<=end-start<=5400 or max(len(x),len(y))>150:
        return
    if any(len(net.tokenizer.encode(z))>175 for z in (x,y,neutral)):
        return
    waves=[pcm,*audio_views(pcm)]
    if len(waves)!=len(PHASES)+1:
        return
    wins,masked,original,offset=[],[],[],[]
    for wave,(speed,pad,_) in zip(waves,(ORIGINAL,*PHASES)):
        a=round(start/speed+pad/16)
        b=min(len(wave)//32,round(end/speed+pad/16))
        if b-a<64:
            return
        length=b-a
        # A decoder may simply dislike any hole in the wave. Move the same
        # mask to each adjacent syllable as a within-utterance control.
        flank=round(.90*length)
        controls=(a>=flank and b+flank<=len(wave)//32 and length<=(1100 if extended else 650))
        batch=[wave,mute(wave,a,b)]
        if controls:
            batch.extend(mute(wave,a+i,b+i) for i in (-flank,flank))
        full,weak,*sides=extract.batch(batch)
        if neutral==x:
            p=net.evaluate([full,full,weak,weak],[neutral,y,neutral,y])
            absolute=p[1]-p[0]
        else:
            p=net.evaluate([full,full,weak,weak,full],[neutral,y,neutral,y,x])
            absolute=p[1]-p[-1]
        if sides:
            q=net.evaluate([sides[0],sides[0],sides[1],sides[1]],[neutral,y,neutral,y])
            offset.append(.5*(q[1]-q[0]+q[3]-q[2])-(p[3]-p[2]))
        wins.append(p[1]-p[0])
        masked.append(p[3]-p[2])
        original.append(absolute)
    return wins,masked,original,offset

