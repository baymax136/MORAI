"""Two-source time/frequency masking on a short contested interval only.

Both signals retain the phase of the recording. Their sum reconstructs the
mono input. Slot order is deliberately anonymous. It cannot be used to
associate people across calls, or to auto-join two lines of conversation.
"""
import torch
from torch import nn
from torch.nn import functional as F

FFT=512
HOP=160
BANDS=32
GROUP=FFT//2//BANDS
CONFIG=dict(channels=32,hidden=24,pairs=4)


class Sweep(nn.Module):
    def __init__(self,channels,hidden):
        super().__init__()
        self.norm=nn.LayerNorm(channels)
        self.scan=nn.GRU(channels,hidden,batch_first=True,bidirectional=True)
        self.merge=nn.Linear(hidden*2,channels)

    def forward(self,x):
        b,n,m,c=x.shape
        z=self.norm(x).reshape(b*n,m,c)
        y=self.scan(z)[0]
        return x+F.dropout(self.merge(y).reshape(b,n,m,c),.07,self.training)


class Separate(nn.Module):
    def __init__(self,channels=32,hidden=24,pairs=4):
        super().__init__()
        self.input=nn.Linear(GROUP*3+4,channels)
        self.layers=nn.ModuleList(Sweep(channels,hidden) for i in range(pairs*2))
        self.scale=nn.LayerNorm(channels)
        self.mask=nn.Linear(channels,GROUP*2)
        self.register_buffer('window',torch.hann_window(FFT),persistent=False)
        bands=torch.linspace(-1.,1.,BANDS)
        pos=torch.stack((bands,bands.square(),torch.sin(bands*3.14),torch.cos(bands*3.14)),-1)
        self.register_buffer('position',pos[None,None],persistent=False)

    def project(self,wave):
        spec=torch.stft(wave.float(),FFT,HOP,window=self.window,center=True,
                        pad_mode='constant',return_complex=True)
        b,f,t=spec.shape
        power=spec[:,1:].abs().transpose(1,2).contiguous()
        global_std=power.square().mean((1,2),keepdim=True).clamp_min(1e-9).sqrt()
        x=((power/global_std)+1e-6).pow(.35)
        reduced=x.reshape(b,t,BANDS,GROUP)
        local=x/(x.mean(2,keepdim=True)+.12)
        track=x/(x.mean(1,keepdim=True)+.12)
        inputs=torch.cat((reduced,local.reshape_as(reduced),track.reshape_as(reduced),
                          self.position.expand(b,t,-1,-1)),dim=-1)
        y=self.input(inputs)
        for block in self.layers:
            y=block(y).transpose(1,2).contiguous()
        logits=self.mask(self.scale(y)).reshape(b,t,BANDS,2,GROUP)
        logits=logits.permute(0,3,2,4,1).reshape(b,2,f-1,t)
        return spec,F.pad(logits.float(),(0,0,1,0))

    def render(self,spec,logits,samples,sharpness=1.):
        masks=(logits*sharpness).softmax(1)
        separated=(masks*spec[:,None]).flatten(0,1)
        waves=torch.istft(separated,FFT,HOP,window=self.window,center=True,length=samples)
        return waves.view(len(spec),2,samples)

    def forward(self,wave):
        return self.render(*self.project(wave),wave.shape[-1])


class Signals:
    """Load once. Do not keep PCM, inferred masks, speaker slots or excerpts."""
    def __init__(self,values,device):
        self.device=device
        net=Separate(**CONFIG)
        net.load_state_dict({k:torch.from_numpy(v) for k,v in values.items()},strict=True)
        self.net=net.to(device).eval()

    @torch.inference_mode()
    def render(self,pcm,sharpness=1.):
        import numpy as np
        if not isinstance(pcm,bytes) or len(pcm)%2 or not 5120<=len(pcm)<=32000*9:
            raise ValueError('Outside the review range')
        x=np.frombuffer(pcm,dtype='<i2').astype(np.float32)
        v=torch.from_numpy(x).to(self.device)
        v=v-v.mean()
        scale=v.std().clamp_min(2.)
        v=v/scale
        sources=self.net.render(*self.net.project(v[None]),len(v),sharpness)[0]
        if not (sources.sum(0)-v).abs().max()<.0002:
            raise ValueError('Inconsistent mask reconstruction')
        signals=sources.cpu().numpy()
        for z in signals:
            # Keep a quiet slot quiet. Never normalize digital silence to speech.
            high=max(1.,float(np.percentile(np.abs(z),99.95)))
            gain=min(24300/high,8*float(scale))
            yield np.clip(np.rint(z*gain),-32765,32765).astype('<i2')


