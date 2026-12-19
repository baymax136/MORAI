"""Optional PyTorch CUDA reader for the shared 1.6 graph. No ONNX package needed."""
import math,torch
from torch import nn
from torch.nn import functional as F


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
        y=F.scaled_dot_product_attention(q,k,v,attn_mask=pad)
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
        pad=(ids==0)[:,None,None,:].to(x.dtype)*-10000
        out=[]
        for i,layer in enumerate(self.layers):
            x=layer(x,pad)
            if i in (3,7,11):out.append(x)
        logits=F.linear(self.last(F.gelu(self.transform(x))),self.word.weight,self.bias)
        return (logits,*out)


import numpy as np

def from_graph(raw,spec,vocab,device='cuda'):
    def tensor(loc):
        offset,shape,kind=loc
        count=int(np.prod(shape))
        if (kind not in ('<f4','<f2','i1') or offset<0 or count<=0 or count>12_000_000
            or offset+count*np.dtype(kind).itemsize>len(raw)):raise ValueError('Invalid weight bounds')
        return torch.from_numpy(np.frombuffer(raw,kind,count,offset).reshape(shape).copy())
    # Never load pickled modules. Bind by expected names, shapes and supported dtypes.
    with torch.device('meta'):
        model=Corrector(vocab)
    params={}
    dtype=torch.float16 if device=='cuda' else torch.float32
    for k,v in model.named_parameters():
        item=spec['tensors'][k]
        val=tensor(item['data'])
        if 'scale' in item:
            scale=tensor(item['scale'])
            val=val.float()*scale.unsqueeze(1-item['axis'])
        if item.get('transpose'):val=val.t()
        if val.shape!=v.shape:raise ValueError('Unexpected shape '+k)
        params[k]=val.contiguous().to(device=device,dtype=dtype)
    model.load_state_dict(params,strict=True,assign=True)
    return model.eval().requires_grad_(False)

class CUDA:
    def __init__(self,raw,spec,vocab):
        if not torch.cuda.is_available():raise RuntimeError('No CUDA provider')
        self.device=torch.cuda.current_device()
        self.name=torch.cuda.get_device_name(self.device)
        self.net=from_graph(raw,spec,vocab)
        self.run(np.asarray([[2,5,3]],dtype=np.int64))

    @torch.inference_mode()
    def run(self,ids):
        with torch.cuda.device(self.device):
            tokens=torch.as_tensor(ids,device='cuda',dtype=torch.long)
            return tuple(x.float().cpu().numpy() for x in self.net(tokens))
