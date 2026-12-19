"""Compact CTC syllable reader for the frozen Qwen acoustic features."""
import re
import torch
from torch import nn
from torch.nn import functional as F


def inventory(index):
    bank=sorted({phones[0] for phones in index.p.values()})
    if len(bank)!=410:
        raise ValueError('Unexpected phone inventory')
    numbers={phone:i+1 for i,phone in enumerate(bank)}
    return {k:numbers[v[0]] for k,v in index.p.items()}


def units(text):
    """One non-Mandarin label per word. Written decimals are protected separately."""
    return re.findall(r"[一-鿿]|[A-Za-z]+(?:['’-][A-Za-z]+)*|\d+",text)


def labels(text,book):
    return [411 if c[0].isascii() else book.get(c,0) for c in units(text)]


class Reader(nn.Module):
    """A shared linear probe or two-layer probe on weighted encoder layers."""
    def __init__(self,ntaps=5,hidden=0,per_channel=False,switch=False):
        super().__init__()
        self.mix=nn.Parameter(torch.zeros(ntaps,1024 if per_channel else 1))
        self.project=nn.Linear(1024,hidden,bias=True) if hidden else None
        self.classify=nn.Linear(hidden or 1024,412 if switch else 411)
        nn.init.normal_(self.classify.weight,std=.007)
        nn.init.zeros_(self.classify.bias)
        with torch.no_grad():
            self.classify.bias[0]=1.

    def forward(self,features):
        m=self.mix.float().softmax(0).to(features.dtype)
        x=(features*m).sum(dim=-2,dtype=torch.float32)
        x=F.dropout(x,.1,self.training)
        if self.project is not None:
            x=F.dropout(F.gelu(self.project(x)),.12,self.training)
        return self.classify(x).float()

