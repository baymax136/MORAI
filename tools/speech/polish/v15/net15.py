"""Compact Chinese character corrector, adapted from Google's BERT MLM.
Uses the same tied table for input and output. No Transformers dependency."""
import math,torch
from torch import nn
from torch.nn import functional as F
from safetensors.torch import load_file

def vocabulary(path):
    # splitlines() would turn two Unicode separator tokens into new rows.
    full=path.read_text('utf8').strip().split('\n')
    assert len(full)==21128 and full[103]=='[MASK]' and full[704]=='中'
    codes=[0,100,101,102,103]+[i for i,c in enumerate(full) if len(c)==1 and
                                    ('一'<=c<='鿿' or c in '，、。？！；：的…“”－.,?!0123456789abcdefghijklmnopqrstuvwxyz')]
    vocab={full[i]:j for j,i in enumerate(codes)}
    assert len(vocab)==len(codes)
    return vocab,torch.tensor(codes)

def norm():return nn.LayerNorm(768,eps=1e-12)

class Layer(nn.Module):
    def __init__(self):
        super().__init__()
        self.qkv=nn.Linear(768,2304)
        self.att=nn.Linear(768,768)
        self.l1=norm()
        self.ff=nn.Linear(768,3072)
        self.down=nn.Linear(3072,768)
        self.l2=norm()

    def forward(self,x,pad):
        n,t,_=x.shape
        q,k,v=self.qkv(x).reshape(n,t,3,12,64).permute(2,0,3,1,4).unbind(0)
        if torch.onnx.is_in_onnx_export():
            a=(q @ k.transpose(-1,-2))*.125+pad
            y=a.softmax(-1) @ v
        else:
            y=F.scaled_dot_product_attention(q,k,v,attn_mask=pad,dropout_p=.06 if self.training else 0.)
        z=self.att(y.transpose(1,2).reshape(n,t,768))
        x=self.l1(x+F.dropout(z,.08,self.training))
        y=self.down(F.gelu(self.ff(x)))
        return self.l2(x+F.dropout(y,.08,self.training))

class Corrector(nn.Module):
    def __init__(self,n):
        super().__init__()
        self.word=nn.Embedding(n,768)
        self.position=nn.Parameter(torch.zeros(96,768))
        self.first=norm()
        self.layers=nn.ModuleList([Layer() for _ in range(12)])
        self.transform=nn.Linear(768,768)
        self.last=norm()
        self.bias=nn.Parameter(torch.zeros(n))

    def forward(self,ids):
        x=self.first(self.word(ids)+self.position[:ids.shape[1]])
        pad=(ids==0)[:,None,None,:].float()*-10000
        for layer in self.layers:x=layer(x,pad)
        return F.linear(self.last(F.gelu(self.transform(x))),self.word.weight,self.bias)

@torch.no_grad()
def init(w):
    vocab,keep=vocabulary(w/'vocab.txt')
    m=Corrector(len(vocab))
    state=load_file(w/'model.safetensors')
    e='bert.embeddings.'
    def linear(layer,key):
        layer.weight.copy_(state[key+'.weight'])
        layer.bias.copy_(state[key+'.bias'])
    def ln(layer,key):
        layer.weight.copy_(state[key+'.gamma'])
        layer.bias.copy_(state[key+'.beta'])
    m.word.weight.copy_(state[e+'word_embeddings.weight'][keep])
    m.position.copy_(state[e+'position_embeddings.weight'][:96]+state[e+'token_type_embeddings.weight'][0])
    ln(m.first,e+'LayerNorm')
    for i,layer in enumerate(m.layers):
        p=f'bert.encoder.layer.{i}.'
        for key,value in layer.qkv.named_parameters():
            value.copy_(torch.cat([state[p+'attention.self.'+k+'.'+key] for k in ['query','key','value']]))
        linear(layer.att,p+'attention.output.dense')
        ln(layer.l1,p+'attention.output.LayerNorm')
        linear(layer.ff,p+'intermediate.dense')
        linear(layer.down,p+'output.dense')
        ln(layer.l2,p+'output.LayerNorm')
    linear(m.transform,'cls.predictions.transform.dense')
    ln(m.last,'cls.predictions.transform.LayerNorm')
    m.bias.copy_(state['cls.predictions.bias'][keep])
    return m,vocab
