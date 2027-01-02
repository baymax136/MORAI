"""Speaker concurrency on the same frozen features as the syllable reader.

Three simultaneous tasks estimate all overlap, two substantial voices, and
local speech activity. No clustering, enrollment, IDs or identifiable voice
vectors are retained. This path can only request review or veto an edit.
"""
import torch
from torch import nn
from torch.nn import functional as F


class Concurrency(nn.Module):
    def __init__(self,channels=128,dilations=(1,2,3)):
        super().__init__()
        self.mix=nn.Parameter(torch.zeros(5,1024))
        self.project=nn.Linear(1024,channels)
        self.norm=nn.ModuleList(nn.LayerNorm(channels) for _ in dilations)
        self.layers=nn.ModuleList(nn.Conv1d(channels,channels,3,padding=d,dilation=d)
                                  for d in dilations)
        self.read=nn.LayerNorm(channels)
        self.output=nn.Linear(channels,3)

    def forward(self,features,mask=None):
        # Layer weights are channel-specific. No second audio encoder.
        weights=self.mix.softmax(dim=0).to(features.dtype)
        x=(features*weights).sum(-2,dtype=torch.float32)
        x=F.dropout(x,.12,self.training)
        x=F.gelu(self.project(x))
        for norm,layer in zip(self.norm,self.layers):
            y=norm(x)
            if mask is not None:
                y=y*mask.unsqueeze(-1)
            y=layer(y.transpose(1,2)).transpose(1,2)
            x=x+F.dropout(F.gelu(y),.16,self.training)
        return self.output(self.read(x)).float()

