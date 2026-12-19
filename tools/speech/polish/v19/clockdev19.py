"""Recompute on prior development panels. Do not include the final held-out recordings."""
from pathlib import Path
import torch,sys
from field19 import letters,digest,fingerprint
from record19 import load_run
from voiceablate19 import PANELS
from finalspeech19 import EXTRA
from clockbank19 import write,Draft,SUPPORTED
from relisten19 import Likelihood,load_index,Codec
from audio18 import verified,MODEL,WEIGHTS
DEV=tuple(dict.fromkeys([*PANELS,*EXTRA,'hesitate19']))


def arguments(work,name):
    if name not in DEV:
        raise ValueError('Use only approved observations')
    doc=load_run(work,name,'whole')
    rows=[v['heard'][0]for v in doc['rows']]
    items=[Draft(i,0,t,'development')for i,t in enumerate(rows)
           if SUPPORTED.fullmatch(t) and 5<=len(letters(t))<=105]
    source=dict(tag=name,drafts=fingerprint(rows),pcm=doc['source'],script=digest(Path(__file__)))
    return work/'dev-clocks'/(name+'.bin'),(work,name),items,source


def codec(models):
    with verified(Path(models),MODEL,WEIGHTS).open('rb')as f:
        index,_,_=load_index(f)
    return Codec(index)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Validation required')
    w,m=map(Path,sys.argv[1:3])
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.32)
    net=Likelihood(m)
    for name in (sys.argv[3:]or DEV):
        write(net,*arguments(w,name))

