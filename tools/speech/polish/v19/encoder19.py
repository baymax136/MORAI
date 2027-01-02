"""Read the frozen acoustic tower of the *existing* Qwen3-ASR GGUF on CUDA.

This is a feature tap, not an extra ASR model. The text decoder and the audio
projection are never loaded here. Requires exactly the same pinned file as the
native transcriber. Implements the Q5_K and Q8_0 storage layouts used by ggml.
"""
from pathlib import Path
import math,struct
import numpy as np
import torch
from torch.nn import functional as F
from audio18 import verified,MODEL,WEIGHTS,checked


def header(file):
    def take(fmt):
        return struct.unpack('<'+fmt,file.read(struct.calcsize('<'+fmt)))[0]
    def string():
        n=take('Q')
        if n>4096:
            raise ValueError('Invalid GGUF field name')
        return file.read(n).decode()
    def skip(kind,count=1):
        if kind==8:
            for _ in range(count):
                file.seek(take('Q'),1)
        elif kind==9:
            child=take('I')
            skip(child,take('Q'))
        else:
            width={0:1,1:1,2:2,3:2,4:4,5:4,6:4,7:1,10:8,11:8,12:8}[kind]
            file.seek(width*count,1)
    if file.read(4)!=b'GGUF' or (take('I'),take('Q'),take('Q'))!=(3,709,72):
        raise ValueError('Expected pinned 1.7B Q5_K_M')
    for _ in range(72):
        string()
        skip(take('I'))
    index=[]
    for _ in range(709):
        k=string()
        shape=tuple(reversed([take('Q') for _ in range(take('I'))]))
        kind,offset=take('I'),take('Q')
        if k.startswith(('frontend.','enc.')):
            index.append((k,shape,kind,offset))
    if len(index)!=399:
        raise ValueError('Acoustic tensor count mismatch')
    return (file.tell()+31)//32*32,index


def unpack(blob,shape,kind):
    """Batch dequantization. Each Q5_K group has 8 affine subblocks of 32."""
    if kind==0:
        return blob.view(torch.float32).reshape(shape)
    if kind==8:
        blocks=blob.reshape(-1,34)
        gain=blocks[:,:2].view(torch.float16).float()
        return (blocks[:,2:].view(torch.int8)*gain).reshape(shape)
    if kind!=13:
        raise ValueError('Unsupported audio tensor')
    blocks=blob.reshape(-1,176)
    alpha,beta=blocks[:,:4].view(torch.float16).float().unbind(1)
    top=blocks[:,4:12].reshape(-1,2,4)
    bits=blocks[:,12:16]
    lo=torch.stack([bits&15,bits>>4],1)
    scalar=torch.cat([top&63,lo|((top>>6)<<4)],2).float()
    gain=alpha[:,None]*scalar[:,0]
    bias=beta[:,None]*scalar[:,1]
    hi=blocks[:,16:48]
    powers=torch.arange(8,device=blob.device,dtype=torch.uint8)
    msb=((hi[:,None,:]>>powers[None,:,None])&1)<<4
    digits=blocks[:,48:].reshape(-1,4,32)
    low=torch.stack((digits&15,digits>>4),2).reshape(-1,8,32)
    return ((msb|low).float()*gain[:,:,None]-bias[:,:,None]).reshape(shape)


def read_audio(path,device,depth):
    """Keep one dense device copy of the requested prefix. No derived weights on disk."""
    values={}
    with path.open('rb') as file:
        start,index=header(file)
        for name,shape,kind,offset in index:
            if name.startswith(('enc.ln_post','enc.proj')):
                continue
            if name.startswith('enc.blocks.') and int(name.split('.')[2])>=depth:
                continue
            unit,size={0:(1,4),8:(32,34),13:(256,176)}[kind]
            n=math.prod(shape)
            if n%unit:
                raise ValueError('Invalid quantized block dimensions')
            file.seek(start+offset)
            raw=torch.frombuffer(bytearray(file.read(n//unit*size)),dtype=torch.uint8)
            dense=unpack(raw.to(device),shape,kind)
            values[name]=dense if name.startswith('frontend.') else dense.half()
    for i in range(depth):
        root=f'enc.blocks.{i}.attn.'
        for kind in ('weight','bias'):
            values[root+'qkv.'+kind]=torch.cat([values.pop(root+x+'.'+kind) for x in ('q','k','v')])
    for i in range(3):
        key=f'enc.conv.{i}.weight'
        values[key]=values[key].contiguous(memory_format=torch.channels_last)
    return values


class Acoustic:
    """Frozen 128-bin log-Mel frontend and transformer. 13 frames per second."""
    def __init__(self,models,levels=(12,16,20,22,24),device='cuda'):
        if not torch.cuda.is_available() or torch.device(device).type!='cuda':
            raise RuntimeError('Acoustic verification requires CUDA')
        path=verified(Path(models),MODEL,WEIGHTS)
        self.levels=tuple(levels)
        if not self.levels or self.levels!=tuple(sorted(set(self.levels))) or not 1<=min(levels)<=max(levels)<=24:
            raise ValueError('Bad tap positions')
        self.device=device
        with torch.inference_mode():
            self.w=read_audio(path,device,max(levels))
            theta=torch.arange(13,device=device)[:,None]*torch.exp(
                    torch.arange(512,device=device)*(math.log(.0001)/511))
            self.position=torch.cat((theta.sin(),theta.cos()),-1).half()

    def mel(self,pcm):
        signal=np.frombuffer(checked(pcm),'<i2').astype(np.float32)
        t=torch.from_numpy(signal).to(self.device)/32768.
        spectrum=torch.stft(t,n_fft=400,hop_length=160,win_length=400,
                            window=self.w['frontend.window'],center=True,pad_mode='reflect',return_complex=True)
        power=spectrum[:,:-1].abs().square()
        log=(self.w['frontend.mel_filterbank']@power).clamp_min_(1e-10).log10_()
        return (log.clamp_min(log.max()-8)+4)*.25

    @torch.inference_mode()
    def batch(self,waves):
        if not 1<=len(waves)<=32:
            raise ValueError('Expected 1 to 32 turns')
        ms=[self.mel(x) for x in waves]
        blocks=[(x.size(1)+99)//100 for x in ms]
        lengths=[(x.size(1)//100)*13+(x.size(1)%100+7)//8 for x in ms]
        if sum(blocks)>384:
            raise ValueError('Audio batch too large')
        parts=[F.pad(t,(0,100*n-t.size(1))).view(128,n,100).transpose(0,1) for t,n in zip(ms,blocks)]
        values=self.w
        segments=torch.cat(parts)[:,None].half().contiguous(memory_format=torch.channels_last)
        def block(x):
            for j in range(3):
                prefix=f'enc.conv.{j}.'
                x=F.gelu(F.conv2d(x,values[prefix+'weight'],values[prefix+'bias'],stride=2,padding=1))
            x=x.permute(0,3,1,2).flatten(2)
            return F.linear(x,values['enc.conv_out.weight'])+self.position
        encoded=torch.cat([block(z) for z in segments.split(40)])
        turns=[a.flatten(0,1)[:s] for a,s in zip(encoded.split(blocks),lengths)]
        x=torch.nn.utils.rnn.pad_sequence(turns,batch_first=True)
        b,n,_=x.shape
        t=torch.arange(n,device=self.device)
        valid=t[None,:]<torch.tensor(lengths,device=self.device)[:,None]
        attn=valid[:,None,None,:]
        if n>104:
            attn=attn & ((t//104)[:,None]==(t//104)[None,:])[None,None]
        def linear(y,k):
            return F.linear(y,values[k+'.weight'],values[k+'.bias'])
        def norm(y,k):
            return F.layer_norm(y,(1024,),values[k+'.weight'],values[k+'.bias'])
        frames=[]
        for i in range(max(self.levels)):
            name=f'enc.blocks.{i}.'
            y=norm(x,name+'norm_attn')
            q,k,v=linear(y,name+'attn.qkv').view(b,n,3,16,64).permute(2,0,3,1,4).unbind(0)
            z=F.scaled_dot_product_attention(q,k,v,attn_mask=attn)
            x=x+linear(z.transpose(1,2).reshape(b,n,1024),name+'attn.out')
            y=norm(x,name+'norm_ffn')
            x=x+linear(F.gelu(linear(y,name+'ffn.fc1')),name+'ffn.fc2')
            if i+1 in self.levels:
                frames.append(F.layer_norm(x.float(),(1024,)).half())
        out=torch.stack(frames,2)
        if not torch.isfinite(out).all():
            raise ValueError('Invalid acoustic activations')
        return [y[:s] for y,s in zip(out,lengths)]

    def __call__(self,pcm):
        return self.batch([pcm])[0]

