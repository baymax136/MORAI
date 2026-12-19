"""Acoustic evidence for a lost turn, conditioned on the actual ASR draft.

The model sees no words, lexical IDs or speaker embeddings. It reads local
confidence, voiced gaps, their alignment with the draft and activity on the
same time axis. The two channels are whole missing turns and local gaps
in mostly single-speaker speech. Neither channel generates characters.
"""
import numpy as np
import torch
from torch import nn
from torch.nn import functional as F
from torch.nn.utils.rnn import pack_padded_sequence,pad_packed_sequence
from alignment19 import LATIN

CONFIG=dict(features=36,hidden=24,outputs=2)


def features(track,text):
    p=np.exp(track.logp)
    n=len(p)
    ev=track.events
    units,_,path=track.hypotheses(text)
    overlap=track.simultaneous
    v=np.zeros((n,CONFIG['features']),np.float32)
    v[:,:3]=overlap
    v[:,3]=p[:,0]
    top=p[:,1:].max(1)
    v[:,4]=top
    v[:,5]=np.partition(p[:,1:],-2,axis=1)[:,-2]
    v[:,6]=p[:,LATIN]
    v[:,7]=-np.sum(p*track.logp,axis=-1)/4.
    v[:,8]=np.sum(p*p,axis=-1)
    v[:,9]=top/(1.000001-p[:,0])
    has=np.zeros(412,bool)
    for u in units:
        for k in u.alternatives:
            if k>0:
                has[k]=True
    v[:,10]=p[:,has].sum(1)
    v[:,11]=v[:,10]/(1.000001-p[:,0])
    length=len(units)
    count=len(ev)
    paired=len(path)
    v[:,12:17]=(min(1.5,length/n),min(1.5,count/n),paired/max(count,1),
                  paired/max(length,1),np.clip((count-length)/7,-1.,1.))
    t=np.arange(n)
    v[:,17]=np.maximum(0,1-t/14)
    v[:,18]=np.maximum(0,1-(n-1-t)/14)
    v[:,19]=min(1.,n/150.)
    align={k:j for j,k in path}
    for k,e in enumerate(ev):
        i=e.frame
        v[i,20:24]=(1.,e.probability,k in align,e.phone==LATIN)
        if k in align:
            u=units[align[k]]
            v[i,24]=u.number or u.phone==LATIN
            v[i,25]=u.value in ('嗯','啊','哦','呃','哎','哈','唔','呀','诶','噢','欸')
            v[i,26]=(align[k]+.5)/max(1,length)-(i+.5)/n
    # The same gap can span a variable number of frames, with arbitrary
    # unmatched characters on both sides. Include boundary gaps explicitly.
    prev=(-1,-1,-1)
    for j,k,frame in [*((j,k,ev[k].frame) for j,k in path),(length,count,n)]:
        a,b,left=prev
        start=left+1
        if frame>start:
            m=k-b-1
            r=j-a-1
            z=v[start:frame]
            z[:,27:32]=(min(1.,m/5),min(1.,r/5),np.clip((m-r)/4,-1.,1.),
                        min(1.,(frame-start)/18),min(1.,max(0,frame-start-2*r)/14))
            z[:,32]=np.minimum(1.,(t[start:frame]-left)/12)
            z[:,33]=np.minimum(1.,(frame-t[start:frame])/12)
            conf=[e.probability for e in ev[b+1:k]]
            z[:,34]=min(1.,sum(conf)/4)
            z[:,35]=max(conf,default=0.)
        prev=(j,k,frame)
    return v


class Missing(nn.Module):
    def __init__(self,features=36,hidden=24,outputs=2):
        super().__init__()
        self.first=nn.GRU(features,hidden,batch_first=True,bidirectional=True)
        self.norm=nn.LayerNorm(hidden*2)
        self.second=nn.GRU(hidden*2,hidden,batch_first=True,bidirectional=True)
        self.read=nn.Linear(hidden*2,outputs)

    def forward(self,x,lengths=None):
        def run(net,x):
            if lengths is None:
                return net(x)[0]
            packed=pack_padded_sequence(x,lengths,batch_first=True,enforce_sorted=False)
            return pad_packed_sequence(net(packed)[0],batch_first=True,total_length=x.size(1))[0]
        y=run(self.first,x)
        z=run(self.second,F.dropout(self.norm(y),.16,self.training))
        return self.read(F.dropout(y+z,.18,self.training))


def smooth(values):
    return np.convolve(values,(.1,.2,.4,.2,.1),'same')


def best(trace,k):
    values=smooth(trace[:,k])
    j=int(np.argmax(values))
    return j,float(values[j])
