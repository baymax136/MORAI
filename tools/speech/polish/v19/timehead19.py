"""Contextual speech timing on one utterance. No cross-request cache."""
import numpy as np

CONFIG=dict(features=218,hidden=48,outputs=10,dilations=[1,2,4,1,2,1])


def shapes(config):
    f,d,o=(config[k] for k in ('features','hidden','outputs'))
    result={'project.weight':(d,f),'project.bias':(d,),'risk.weight':(o,d),'risk.bias':(o,)}
    for j in range(len(config['dilations'])):
        result.update({f'norm.{j}.weight':(d,),f'norm.{j}.bias':(d,),
                       f'kernel.{j}.weight':(2*d,d,3),f'kernel.{j}.bias':(2*d,)})
    return result


def predict(state,obs,config=CONFIG):
    def sigmoid(x):
        return 1./(1.+np.exp(-np.clip(x,-30.,30.)))
    f=np.asarray(obs,'f')
    if f.ndim!=2 or not 1<=len(f)<=101 or f.shape[1]!=config['features'] or not np.isfinite(f).all():
        raise ValueError('Invalid timing observations')
    x=f@state['project.weight'].T+state['project.bias']
    for i,d in enumerate(config['dilations']):
        scale=f'norm.{i}.'
        kernel=f'kernel.{i}.'
        a=x-x.mean(1,keepdims=True)
        a=a/np.sqrt((a*a).mean(1,keepdims=True)+1.e-5)
        a=a*state[scale+'weight']+state[scale+'bias']
        z=np.pad(a,((d,d),(0,0)))
        seq=np.stack([z[k:k+len(a)]for k in (0,d,2*d)],axis=2)
        w=state[kernel+'weight']
        delta,gate=np.split(seq.reshape(len(seq),-1)@w.reshape(len(w),-1).T+state[kernel+'bias'],2,1)
        x=x+delta*sigmoid(gate)
    result=x@state['risk.weight'].T+state['risk.bias']
    if not np.isfinite(result).all():raise ValueError('Unstable timing estimate')
    return sigmoid(result)

