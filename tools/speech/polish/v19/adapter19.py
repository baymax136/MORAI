"""Optional low-rank update of the repair head, only for spontaneous restarts.

The deployed parameters are two narrow factors per projection. They are
combined with the unchanged text head once, entirely in local memory.
"""
import numpy as np

UPDATE={'input':(795,192,2), 'label':(192,14,2),
        **{f'layers.{i}.triplet':(192,576,3) for i in range(3)}}
CONFIG={k:list(v) for k,v in UPDATE.items()}


def shapes():
    values={}
    for name,(cols,rows,r) in UPDATE.items():
        values[name+'.left']=(rows,r)
        values[name+'.right']=(r,cols)
    return values


def adapted(base,delta):
    if {k:v.shape for k,v in delta.items()}!=shapes():
        raise ValueError('Incompatible conversational parameters')
    out=dict(base)
    for name,(cols,rows,r) in UPDATE.items():
        weight=name+'.weight'
        if out[weight].shape!=(rows,cols):
            raise ValueError('Incompatible projection')
        patch=delta[name+'.left'].astype(np.float32)@delta[name+'.right'].astype(np.float32)
        out[weight]=base[weight].astype(np.float32)+patch
    return out
