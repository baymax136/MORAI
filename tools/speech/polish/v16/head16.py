"""Two adjacent contextual states locate an omitted span and estimate its length."""
import torch
from torch import nn
from torch.nn import functional as F

class GapHead(nn.Module):
    def __init__(self):
        super().__init__()
        self.reduction=nn.Linear(2304,256)
        self.join=nn.Linear(768,192)
        self.intent=nn.Linear(192,1)
        self.width=nn.Linear(192,3)
        self.rebuild=nn.Linear(256,768)
        nn.init.zeros_(self.rebuild.weight)
        nn.init.zeros_(self.rebuild.bias)
        self.drop=nn.Dropout(.14)

    def reduce(self,layers):
        return F.gelu(self.reduction(torch.cat(layers,dim=-1)))

    def forward(self,features):
        z=self.drop(self.reduce(features))
        a,b=z[:,:-1],z[:,1:]
        mid=self.drop(F.gelu(self.join(torch.cat([a,b,a*b],dim=-1))))
        return self.intent(mid).squeeze(-1),self.width(mid)

    def fill(self,slices,logits,table):
        residual=self.rebuild(self.drop(self.reduce(slices)))
        return logits+F.linear(residual,table)
