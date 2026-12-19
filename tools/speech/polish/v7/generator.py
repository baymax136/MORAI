"""mT5 edit generation. A patch consists of two source pointers (inclusive)
and zero or more replacement characters. Zero ends the program. Decoder
tokens are conditioned on every previous pointer and emitted character.
"""
import math
import torch
from torch import nn
from torch.nn import functional as F
from network import Block, buckets, norm, WIDTH as D, HEADS as H, DEPTH as K
from codec import MARKS

INNER = H*K
STEPS = 24


class Encoder(nn.Module):
    def __init__(self, old):
        super().__init__()
        self.words = nn.Embedding.from_pretrained(old['words.weight'], freeze=True)
        self.layers = nn.ModuleList(Block(None, i) for i in range(8))
        self.boundary = nn.Embedding(len(MARKS), D, padding_idx=0)
        self.bias = nn.Parameter(old['bias'])
        self.final = nn.Parameter(old['final'])
        self.load_state_dict({k:old[k] for k in self.state_dict()}, strict=True)
        self.register_buffer('positions', buckets(), persistent=False)
        # bucket 0 is missing timing, not a measured zero pause
        self.pauses = nn.Embedding(7, D, padding_idx=0)
        self.echo = nn.Embedding(9, D, padding_idx=0)
        self.content = nn.LayerNorm(D)
        self.context = nn.LayerNorm(D)
        self.reduce = nn.Linear(2*D, D)
        self.norm = nn.LayerNorm(D)
        self.support = nn.Linear(D, 3)

    def forward(self, feats):
        ids, marks, gaps, echo = feats.unbind(1)
        n = ids.shape[1]
        raw = self.words(ids)
        x = raw + 2.*self.boundary(marks) + .45*self.pauses(gaps) + .5*self.echo(echo)
        bias = self.bias[self.positions[:n,:n]].permute(2,0,1)[None,:,:,:]
        mask = (ids == 0).float() * -10000.
        for block in self.layers:
            x = block(x, bias + mask[:,None,None,:])
        z = self.norm(self.reduce(torch.cat([self.context(norm(x,self.final)), self.content(raw)], -1)))
        return z, mask, self.support(z)


class Layer(nn.Module):
    def __init__(self, weights, i):
        super().__init__()
        def get(s):
            return weights[f'decoder.block.{i}.layer.{s}.weight']
        def linear(s):
            return nn.Parameter(get(s))
        self.pre = linear('0.layer_norm')
        self.cross = linear('1.layer_norm')
        self.post = linear('2.layer_norm')
        self.qkv = nn.Parameter(torch.cat([get('0.SelfAttention.' + a) for a in 'qkv']))
        self.o = linear('0.SelfAttention.o')
        self.q = linear('1.EncDecAttention.q')
        self.kv = nn.Parameter(torch.cat([get('1.EncDecAttention.' + a) for a in 'kv']))
        self.out = linear('1.EncDecAttention.o')
        self.up = nn.Parameter(torch.cat([get('2.DenseReluDense.wi_' + a) for a in '01']))
        self.down = linear('2.DenseReluDense.wo')
        self.drop = nn.Dropout(.07)

    def forward(self, x, bias, memory, mask):
        b, n, _ = x.shape
        a = F.linear(norm(x,self.pre), self.qkv)
        q,k,v = a.view(b,n,3,H,K).permute(2,0,3,1,4).unbind(0)
        att = F.scaled_dot_product_attention(q,k,v,bias.to(q.dtype),scale=1.)
        x = x + self.drop(F.linear(att.transpose(1,2).reshape(b,n,INNER),self.o))
        q = F.linear(norm(x,self.cross),self.q).view(b,n,H,K).transpose(1,2)
        k,v = F.linear(memory,self.kv).view(b,-1,2,H,K).permute(2,0,3,1,4).unbind(0)
        att = F.scaled_dot_product_attention(q,k,v,mask[:,None,None,:].to(q.dtype),scale=1.)
        x = x + self.drop(F.linear(att.transpose(1,2).reshape(b,n,INNER),self.out))
        a,big = F.linear(norm(x,self.post), self.up).chunk(2,-1)
        return x + self.drop(F.linear(F.gelu(a,approximate='tanh')*big,self.down))


class Decoder(nn.Module):
    def __init__(self, weights, count):
        super().__init__()
        self.count = count
        self.token = nn.Embedding(count+1,D)
        self.kind = nn.Embedding(3,D)
        self.inp = nn.Linear(D,D)
        self.layers = nn.ModuleList(Layer(weights, i) for i in range(8))
        self.bias = nn.Parameter(weights['decoder.block.0.layer.0.SelfAttention.relative_attention_bias.weight'])
        self.final = nn.Parameter(weights['decoder.final_layer_norm.weight'])
        pos = torch.arange(STEPS)
        rel = pos[:,None]-pos[None,:]
        index = torch.where(rel<16, rel.clamp_min(0),16+(16*torch.log(rel.clamp_min(16)/16)/math.log(8)).long())
        self.register_buffer('positions',index,persistent=False)
        self.register_buffer('causal',(rel<0).float()*-10000.,persistent=False)
        self.scale = nn.LayerNorm(D)
        self.vocab = nn.Linear(D,count)
        self.query = nn.Linear(D,256)
        self.keys = nn.Linear(D,256)

    def forward(self, memory, mask, history, role):
        n = history.shape[1]
        idx = (history-self.count).clamp_min(0)
        context = torch.gather(memory,1,idx[:,:,None].expand(-1,-1,D))
        raw = self.token(history.clamp(0,self.count))
        x = self.kind(role) + raw + (history>=self.count)[:,:,None] * self.inp(context)
        bias = self.bias[self.positions[:n,:n]].permute(2,0,1)[None,:,:,:] + self.causal[:n,:n]
        for block in self.layers:
            x = block(x,bias,memory,mask)
        h = self.scale(norm(x,self.final))
        points = torch.matmul(self.query(h), self.keys(memory).transpose(1,2)) / 16. + mask[:,None,:]
        return torch.cat([self.vocab(h),points],-1)


class Generator(nn.Module):
    def __init__(self, old, weights, count):
        super().__init__()
        self.encoder = Encoder(old)
        self.decoder = Decoder(weights,count)

    def forward(self, feats, history, role):
        hidden,mask,support = self.encoder(feats)
        return self.decoder(hidden, mask, history, role), support
