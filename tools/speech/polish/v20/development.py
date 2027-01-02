"""Acoustic diagnostics on previously used recordings. Never used for product inference."""
import sys,json,re
from pathlib import Path
import numpy as np
from difflib import SequenceMatcher
w,root,say=map(Path,sys.argv[1:4])
sys.path[:0]=[str(root),str(root/'model')]
from field19 import raw,load,save
from audio18 import clean
from listen19 import moment,waveform
from polish19 import Editor
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.21)
ed=Editor(root/'model',backend='cuda',threads=3)
for key in ['16','09','08','M','07']:
    if not (w/('inspect'+key+'.json')).exists():continue
    z=load(w/('inspect'+key+'.json'));rows=load(w/('audio'+key)/'manifest.json')
    for r in z:
        x=clean(r['x'])
        tests={}
        for j,alt in enumerate(r['alt']):
            y=clean(alt)
            for op,p,q,l,b in SequenceMatcher(a=x,b=y,autojunk=False).get_opcodes():
                if b-l<2 or b-l>6 or q-p>2 or b-l<=q-p:continue
                word=y[l:b]
                tests.setdefault((p,q,word),[]).append(j)
        if not tests:continue
        pcm=raw(w,rows[r['i']]);signal=np.frombuffer(pcm,'<i2')
        t=ed.acoustic(say,pcm)
        clips=[waveform(signal,a,b) for a,b in ((1,1860),(.963,1600),(1.034,2720),(.912,2500),(.885,1200),(1,5040))]
        group=[t]+ed._listener.batch([a for a in clips if a])
        units,holes,path=t.hypotheses(r['x'])
        ev=dict(path)
        for (p,q,word),votes in tests.items():
            y=x[:p]+word+x[q:]
            gains=[]
            for tr in group:
                a,b=tr.likelihood(x),tr.likelihood(y)
                if a is not None and b is not None:gains.append(round(b-a,1))
            frames=[(i,t.events[ev[i]].frame)for i in range(max(0,p-2),min(p+2,len(units)))if i in ev]
            print(key,r['i'],x[max(0,p-4):p]+'['+x[p:q]+'>'+word+']'+x[q:q+4],votes,frames,gains,flush=True)
print('ok')
