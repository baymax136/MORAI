"""A dual CTC verifier on frozen, earlier Qwen3-ASR activation levels.

Scores both syllables and frequent characters at every acoustic frame.
The caller does not supply any transcript, timing hints or proposed edits.
Local convolutions have no recurrence and the mask excludes right padding.
"""
import torch
from torch import nn
from torch.nn import functional as F

LEVELS=(5,8,11,14,17)
CONFIG=dict(width=384,hidden=400,layers=2,phones=412,characters=1280)


class Window(nn.Module):
    def __init__(self,width,hidden):
        super().__init__()
        self.scale=nn.LayerNorm(width)
        self.kernel=nn.Conv1d(width,width,5,padding=2,groups=width)
        self.up=nn.Linear(width,hidden)
        self.down=nn.Linear(hidden,width)
        self.amp=nn.Parameter(torch.full((width,),.5))

    def forward(self,x,mask):
        v=self.scale(x)
        if mask is not None:v=v*mask
        v=v+self.kernel(v.transpose(1,2)).transpose(1,2)
        h=F.dropout(F.gelu(self.up(v)),.14,self.training)
        return x+F.dropout(self.down(h),.06,self.training)*self.amp


class Early(nn.Module):
    def __init__(self,width,hidden,layers,phones,characters):
        super().__init__()
        self.mix=nn.Parameter(torch.zeros(len(LEVELS),1024))
        self.proj=nn.Linear(1024,width)
        self.norm=nn.LayerNorm(width)
        self.blocks=nn.ModuleList(Window(width,hidden)for _ in range(layers))
        self.out=nn.LayerNorm(width)
        self.phone=nn.Linear(width,phones)
        self.han=nn.Linear(width,characters)
        for head in (self.phone,self.han):
            nn.init.normal_(head.weight,std=.009)
            nn.init.zeros_(head.bias)
            with torch.no_grad():head.bias[0]=1.15

    def forward(self,x,mask=None):
        weights=self.mix.softmax(0).to(x.dtype)
        h=(x*weights).sum(-2,dtype=torch.float32)
        h=F.gelu(self.norm(self.proj(F.dropout(h,.095,self.training))))
        if mask is not None:mask=mask[:,:,None]
        for layer in self.blocks:h=layer(h,mask)
        z=F.dropout(self.out(h),.10,self.training)
        return self.phone(z).float(),self.han(z).float()

