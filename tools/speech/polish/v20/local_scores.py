"""Review the frozen temporal spotter on development recordings only."""
from pathlib import Path
import sys,numpy as np
w,root,say=map(Path,sys.argv[1:4])
sys.path[:0]=[str(root),str(root/'model')]
from field19 import load,raw
from audio18 import clean
from polish19 import Editor
from voicelist19 import WORDS
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.21)
ed=Editor(root/'model',backend='cuda',threads=4)
for k,idx,p in [('M',209,13),('07',154,24),('M',761,16),('08',288,35),('16',33,16),('M',509,33)]:
    row=load(w/('audio'+k)/'manifest.json')[idx]
    pcm=raw(w,row);t=ed.acoustic(say,pcm)
    x=load(w/('draft'+k+'.json'))[idx]['text'];s=clean(x)
    units,holes,path=t.hypotheses(x)
    pos=dict(path)
    left=next((pos[j]for j in range(p-1,-1,-1)if j in pos),0)
    a=t.events[left].frame
    z=t.voicing[max(0,a-2):a+6,:].max(axis=0)
    print(k,idx,[(WORDS[zz],round(float(z[zz]),1))for zz in np.argsort(-z)[:12]],flush=True)
