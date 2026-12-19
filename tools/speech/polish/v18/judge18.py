"""Read the 40 reallocated neurons of the original FP16 recovery head."""
import numpy as np
from recovery16 import gelu


def scores(model, questions):
    """Each item is (entire text, begin, end). Spans use Python code point offsets."""
    if not questions:
        return np.empty((0,4),np.float32)
    windows=[]
    for s,i,j in questions:
        if not 0<=i<j<=len(s) or j-i>64:
            raise ValueError('Bad decision interval')
        start=max(0,min(len(s)-92,i-(92-(j-i))//2))
        windows.append((s[start:start+92],i-start,j-start))
    model.load()
    params=model.params
    weights=np.vstack([params[k+'.weight'][:,152:] for k in ('intent','width')])
    outputs=[]
    for k in range(0,len(windows),8):
        batch=windows[k:k+8]
        seq=[model.encode(x) for x,_,_ in batch]
        _,layers=model.hidden(seq)
        state=gelu(model.linear(np.concatenate(layers,-1),'reduction'))
        features=np.stack([np.concatenate([v[a],v[b+1],v[a+1:b+1].mean(0)])
                           for v,(_,a,b) in zip(state,batch)])
        middle=gelu(features@params['join.weight'][152:].T+params['join.bias'][152:])
        outputs.append(middle@weights.T)
    return np.vstack(outputs)

