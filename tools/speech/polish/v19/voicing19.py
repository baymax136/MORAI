"""Temporal word evidence from the same five frozen encoder activations.

A little context on either side allows the two syllables to occupy different
numbers of frames. The outputs are peak scores. They are neither a language
model nor permission to insert or replace text.
"""
import math
import torch
from torch import nn
from torch.nn import functional as F
from voicelist19 import WORDS,COUNT


class Voicing(nn.Module):
    def __init__(self):
        super().__init__()
        d=96
        self.weighting=nn.Parameter(torch.zeros(5,1024))
        self.projection=nn.Linear(1024,d)
        self.norm=nn.LayerNorm(d)
        self.window=nn.Parameter(torch.zeros(2,d))
        self.phrase=nn.Conv1d(d,d,3,padding=1)
        self.context=nn.LayerNorm(d)
        self.residual=nn.Parameter(torch.zeros(d))
        self.classify=nn.Linear(d,len(WORDS))
        self.gain=nn.Parameter(torch.ones(len(WORDS)))
        nn.init.constant_(self.classify.bias,-3.6)
        if sum(v.numel() for v in self.parameters())!=COUNT:
            raise RuntimeError('Unexpected parameter count')

    def forward(self,features,mask=None):
        weights=self.weighting.softmax(0).to(features.dtype)
        x=(features*weights).sum(-2,dtype=torch.float32)
        x=self.norm(self.projection(F.dropout(x,.09,self.training)))
        if mask is not None:
            x=x*mask.unsqueeze(-1)
        wings=F.pad(x,(0,0,2,2))
        h=x+self.window[0]*wings[:,:-4]+self.window[1]*wings[:,4:]
        if mask is not None:
            h=h*mask.unsqueeze(-1)
        y=self.phrase(F.dropout(h,.12,self.training).transpose(1,2)).transpose(1,2)
        f=self.context(y)+self.residual.sigmoid()*x
        return self.classify(F.dropout(f,.12,self.training))*self.gain.clamp(.35,3.)


def network(blob,device):
    """The flat stream is in lexical state_dict order and contains only fp16s."""
    import numpy as np
    if len(blob)!=COUNT*2:
        raise ValueError('Voicing weight size mismatch')
    values=np.frombuffer(blob,dtype='<f2')
    if not np.isfinite(values).all():
        raise ValueError('Invalid voicing weights')
    with torch.random.fork_rng(devices=[]):
        net=Voicing()
    state={}
    i=0
    for k,v in sorted(net.state_dict().items()):
        end=i+math.prod(v.shape)
        state[k]=torch.from_numpy(values[i:end].astype(np.float32)).view(v.shape)
        i=end
    if i!=COUNT:
        raise ValueError('Voicing parameter count mismatch')
    net.load_state_dict(state,strict=True)
    return net.eval().to(device)

