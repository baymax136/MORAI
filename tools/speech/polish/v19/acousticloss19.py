"""Perceptual fine-tuning of the small 2-source mask. Training only.

Use the frozen acoustic encoder and frozen syllable probe on the original,
isolated utterances and the corresponding estimates. Preserve syllables,
weak consonants and pauses that a waveform-only objective can discard.
No language decoder, transcription, reference text or field data.
"""
import math
from pathlib import Path
import torch
from torch.nn import functional as F
from encoder19 import read_audio,MODEL,verified,WEIGHTS
from ctc19 import Reader
from weights19 import TAPS,READER
from field19 import load,digest


class Frozen:
    """Training batches are fixed multiples of one second. No padding gradients."""
    def __init__(self,folder,reader):
        from safetensors.torch import load_file
        self.kind=torch.bfloat16
        self.device='cuda'
        path=verified(Path(folder),MODEL,WEIGHTS)
        self.w=read_audio(path,self.device,max(TAPS))
        for k in self.w:
            if k.startswith('enc.'):
                self.w[k]=self.w[k].to(self.kind)
        theta=torch.arange(13,device=self.device)[:,None]*torch.exp(
                torch.arange(512,device=self.device)*(math.log(.0001)/511))
        self.position=torch.cat((theta.sin(),theta.cos()),-1).to(self.kind)
        file=reader/'reader.safetensors'
        assert digest(file)==load(reader/'train.json')['weights']
        self.reader=Reader(**READER).cuda().eval()
        self.reader.load_state_dict(load_file(str(file)))
        self.reader.requires_grad_(False)
        self.key=dict(model=WEIGHTS,reader=digest(file),method=digest(Path(__file__)),
                      encoder=digest(Path(__file__).with_name('encoder19.py')),taps=list(TAPS))

    def encode(self,signal):
        b,n=signal.shape
        assert n%16000==0 and n<=64000
        blocks=n//16000
        w=self.w
        # Identical per-example level for the estimate and its target.
        spectrum=torch.stft(signal.float()*.065,n_fft=400,hop_length=160,win_length=400,
                window=w['frontend.window'],center=True,pad_mode='reflect',return_complex=True)
        mel=w['frontend.mel_filterbank']@spectrum[:,:,:-1].abs().square()
        log=mel.clamp_min(1e-10).log10()
        f=(torch.maximum(log,log.amax((1,2),keepdim=True)-8)+4)*.25
        y=f.reshape(b,128,blocks,100).transpose(1,2).reshape(b*blocks,1,128,100)
        y=y.to(self.kind).contiguous(memory_format=torch.channels_last)
        for j in range(3):
            prefix=f'enc.conv.{j}.'
            y=F.gelu(F.conv2d(y,w[prefix+'weight'],w[prefix+'bias'],stride=2,padding=1))
        y=y.permute(0,3,1,2).flatten(2)
        x=(F.linear(y,w['enc.conv_out.weight'])+self.position).reshape(b,-1,1024)
        length=x.size(1)
        def linear(y,k):
            return F.linear(y,w[k+'.weight'],w[k+'.bias'])
        def norm(y,k):
            return F.layer_norm(y,(1024,),w[k+'.weight'],w[k+'.bias'])
        frames=[]
        for i in range(max(TAPS)):
            name=f'enc.blocks.{i}.'
            y=norm(x,name+'norm_attn')
            q,k,v=linear(y,name+'attn.qkv').view(b,length,3,16,64).permute(2,0,3,1,4).unbind(0)
            z=F.scaled_dot_product_attention(q,k,v)
            x=x+linear(z.transpose(1,2).reshape(b,length,1024),name+'attn.out')
            y=norm(x,name+'norm_ffn')
            x=x+linear(F.gelu(linear(y,name+'ffn.fc1')),name+'ffn.fc2')
            if i+1 in TAPS:
                frames.append(F.layer_norm(x.float(),(1024,)))
        taps=torch.stack(frames,2)
        return taps,self.reader(taps)

    def distance(self,est,truth):
        n=truth.size(-1)
        with torch.no_grad():
            # Fix the permutation from waveform correspondence alone.
            cost=(est.float()*truth).mean((1,2))
            swap=(est.float()*truth.flip(1)).mean((1,2))>cost
            target,guide=self.encode(truth.flatten(0,1))
            p=(guide/1.75).softmax(-1)
            confidence=guide.softmax(-1).amax(-1)
            signal=(1-p[...,0])*confidence
            importance=.15+.85*signal
        ordered=torch.where(swap[:,None,None],est.flip(1),est)
        hidden,logits=self.encode(ordered.reshape(-1,n))
        kl=F.kl_div((logits/1.75).log_softmax(-1),p,reduction='none').sum(-1)
        quality=(importance*kl).sum()/importance.sum().clamp_min(1.)
        # Avoid rewarding confident blank frames over weak speech.
        error=(hidden-target).square().mean(-1).mean(-1)
        semantic=error.mean()
        with torch.no_grad():
            valid=(guide.argmax(-1)!=0)&(confidence>.55)
            same=(logits.argmax(-1)==guide.argmax(-1))&valid
            agree=same.sum()/valid.sum().clamp_min(1)
        return .52*quality+1.65*semantic,torch.stack((quality.detach(),semantic.detach(),agree))

