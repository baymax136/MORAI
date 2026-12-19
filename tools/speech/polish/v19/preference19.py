"""Risk ranking over observed edits. The classifier has no text vocabulary."""
import numpy as np

CONFIG=dict(inputs=93,width=36,hidden=20,outputs=3,replicas=4)


def shapes():
    spec=CONFIG
    cols=[spec[k] for k in ('inputs','width','hidden','outputs')]
    copies=spec['replicas']
    d={'center':(cols[0],),'scale':(cols[0],)}
    for i,(a,b) in enumerate(zip(cols,cols[1:])):
        d['layer'+str(i)+'.weight']=(copies,a,b)
        d['layer'+str(i)+'.bias']=(copies,1,b)
    return d


def predict(state,x):
    features=np.asarray(x,dtype=np.float32)
    if features.ndim!=2 or features.shape[-1]!=CONFIG['inputs'] or not np.isfinite(features).all():
        raise ValueError('Invalid ranking features')
    y=((features-state['center'])*state['scale']).clip(-4.,4.)[None]
    for i in range(3):
        m='layer'+str(i)
        y=y@state[m+'.weight']+state[m+'.bias']
        if i<2:
            y*=1/(1+np.exp(-y.clip(-32,32)))
    p=np.exp(y-y.max(-1,keepdims=True))
    return p/p.sum(-1,keepdims=True)


def scores(probs):
    center=probs.mean(0)
    spread=probs.std(0)
    return center[:,2]-.9*center[:,0]-.55*spread[:,2]-.30*spread[:,0]

