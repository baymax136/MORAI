"""Small gated temporal network over the boundaries in a single utterance."""
import numpy as np

CONFIG=dict(features=84,hidden=32,outputs=4,dilations=[1,2,1,2,4,1])


def shapes():
    d=CONFIG['hidden']
    f=CONFIG['features']
    o=CONFIG['outputs']
    result={'project.weight':(d,f),'project.bias':(d,),'risk.weight':(o,d),'risk.bias':(o,)}
    for i in range(len(CONFIG['dilations'])):
        result.update({f'norm.{i}.weight':(d,),f'norm.{i}.bias':(d,),
                       f'kernel.{i}.weight':(2*d,d,3),f'kernel.{i}.bias':(2*d,)})
    return result


def predict(state,obs):
    def sigmoid(x):
        return 1./(1.+np.exp(-np.clip(x,-30.,30.)))
    f=np.asarray(obs,'f')
    if f.ndim!=2 or f.shape[1]!=CONFIG['features'] or not np.isfinite(f).all():
        raise ValueError('Invalid boundary features')
    x=f@state['project.weight'].T+state['project.bias']
    for i,d in enumerate(CONFIG['dilations']):
        scale=f'norm.{i}.'
        kernel=f'kernel.{i}.'
        y=x-x.mean(1,keepdims=True)
        y=y/np.sqrt((y*y).mean(1,keepdims=True)+1.e-5)
        y=y*state[scale+'weight']+state[scale+'bias']
        z=np.pad(y,((d,d),(0,0)))
        seq=np.stack([z[k:k+len(y)] for k in (0,d,d*2)],axis=2)
        w=state[kernel+'weight']
        ans=seq.reshape(len(seq),-1)@w.reshape(len(w),-1).T+state[kernel+'bias']
        delta,gate=np.split(ans,2,1)
        x=x+delta*sigmoid(gate)
    values=x@state['risk.weight'].T+state['risk.bias']
    if not np.isfinite(values).all():
        raise ValueError('Invalid boundary score')
    return sigmoid(values)

