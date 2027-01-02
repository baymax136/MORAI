"""Small multi-task acoustic coverage head, sharing the two CTC feature streams."""
import numpy as np
from timehead19 import shapes,predict

CONFIG=dict(features=338,hidden=50,outputs=10,dilations=[1,2,4,1,2,1])
FORMAT='acoustic-coverage-v1'
NAME='coverage.bin'
SIZE=217320


def unpack(buf):
    if len(buf)!=SIZE:raise ValueError('Unexpected acoustic evidence size')
    state={}
    i=0
    for key,shape in sorted(shapes(CONFIG).items()):
        n=int(np.prod(shape))
        values=np.frombuffer(buf,'<f2',n,offset=i).reshape(shape)
        if not np.isfinite(values).all():raise ValueError('Nonfinite acoustic evidence')
        state[key]=values.astype('f')
        i+=n*2
    if i!=SIZE:raise ValueError('Acoustic evidence dimensions')
    return state


def measure(state,track,scene,reader,early,glyph):
    from coverage19 import extra
    v=extra(track.alphabet,scene.x,track.logp,early.logp,glyph,track.simultaneous[:,0],reader.symbols)
    return predict(state,np.column_stack((scene.features,v)),CONFIG)

