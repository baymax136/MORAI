"""Local character and syllable evidence from one pass over the frozen audio tower.

No draft is provided to this model. The auxiliary syllable task uses a
separate classifier because many written forms share a pronunciation.
"""
import math
import torch
from torch import nn
from torch.nn import functional as F


class Filter(nn.Module):
    def __init__(self,width,neck,dilation):
        super().__init__()
        self.norm=nn.LayerNorm(width)
        self.gate=nn.Linear(width,neck*2)
        self.depth=nn.Conv1d(neck,neck,3,padding=dilation,dilation=dilation,groups=neck)
        self.merge=nn.Linear(neck,width)

    def forward(self,x,valid):
        act,key=self.gate(self.norm(x)).chunk(2,-1)
        local=self.depth((act*valid).transpose(1,2)).transpose(1,2)
        return x+F.dropout(self.merge(F.silu(local)*key.sigmoid()),.12,self.training)


class Spelling(nn.Module):
    def __init__(self,nchars=2304,width=416,neck=176,levels=5,depth=3):
        super().__init__()
        self.mix=nn.Parameter(torch.zeros(levels,1024))
        self.project=nn.Linear(1024,width)
        self.layers=nn.ModuleList([Filter(width,neck,1 if j%2==0 else 2)for j in range(depth)])
        self.norm=nn.LayerNorm(width)
        self.phones=nn.Linear(width,412)
        self.chars=nn.Linear(width,nchars)
        for m in (self.chars,self.phones):
            nn.init.normal_(m.weight,std=.011)
            nn.init.zeros_(m.bias)
            with torch.no_grad():
                m.bias[0]=1.

    def forward(self,taps,mask):
        m=self.mix.float().softmax(0).to(taps.dtype)
        x=(taps*m).sum(-2,dtype=torch.float32)
        x=self.project(F.dropout(x,.13,self.training))
        valid=mask.unsqueeze(-1).to(x.dtype)
        for layer in self.layers:
            x=layer(x,valid)
        out=F.dropout(self.norm(x),.16,self.training)
        return self.chars(out).float(),self.phones(out).float()


def weights(config,vocab,blob,device):
    import numpy as np
    if (config.get('nchars')!=len(vocab) or not 128<=len(vocab)<=4000 or len(set(vocab))!=len(vocab)
            or not 160<=config['width']<=640 or not 64<=config['neck']<=320 or
            config.get('depth') not in (1,2,3,4) or config.get('levels')!=5):
        raise ValueError('Unknown listener layout')
    net=Spelling(**config)
    src={}
    off=0
    for key,z in sorted(net.state_dict().items()):
        arr=np.frombuffer(blob,dtype='<f2',count=z.numel(),offset=off).reshape(tuple(z.shape))
        off+=z.numel()*2
        if not np.isfinite(arr).all():
            raise ValueError('Invalid listener weight')
        src[key]=torch.from_numpy(arr.astype('float32'))
    if off!=len(blob):
        raise ValueError('Bad listener size')
    net.load_state_dict(src,strict=True)
    return net.to(device).eval()

