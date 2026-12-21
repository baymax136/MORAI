"""Local acoustic gap and intervention study on development clips."""
from pathlib import Path
import sys, json
import numpy as np
w,root,say=map(Path,sys.argv[1:4])
sys.path[:0]=[str(root),str(root/'model')]
from field19 import load,raw
from audio18 import clean,views
from listen19 import moment,waveform
from language19 import Recognizer
from polish19 import Editor
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.22)
ed=Editor(root/'model',backend='cuda',threads=4)
with Recognizer(say/'runtime-2.2.1',say)as rec:
    for k,idx,p in [('M',209,13),('07',154,24),('M',761,16),('08',288,35),('16',33,16),('M',509,33)]:
        row=load(w/('audio'+k)/'manifest.json')[idx]
        pcm=raw(w,row);t=ed.acoustic(say,pcm)
        x=load(w/('draft'+k+'.json'))[idx]['text'];s=clean(x)
        units,holes,path=t.hypotheses(x)
        pos=dict(path)
        left=next((pos[j]for j in range(p-1,-1,-1)if j in pos),0)
        a=max(0,left-5);b=min(len(t.events),left+6)
        bind={m:i for i,m in path}
        print(k,idx,x,len(pcm)//32,[(e.frame,round(e.probability,2),t.alphabet.names[e.phone],s[bind[j]]if j in bind else '_') for j,e in enumerate(t.events[a:b],a)],flush=True)
        start,stop=t.events[left-1].frame,max(t.events[min(len(t.events)-1,left+1)].frame,t.events[left].frame+1)
        print('area',round(float(t.simultaneous[start:stop,0].max()),2),t.voicing.shape,flush=True)
        sig=np.frombuffer(pcm,'<i2')
        pivot=moment(t.events[left])
        lo=max(0,pivot-22800);hi=min(len(sig),pivot+25800)
        for rate,delay,lang in [(.963,1600,0),(1.034,2720,1),(1.,4200,1),(.915,800,0),(.988,2240,1)]:
            clip=waveform(sig[lo:hi],rate,delay)
            if clip:print('local',rate,rec.mandarin(clip) if lang else rec.decode(clip),flush=True)
        for offset in (-4000,-1850,0,1300):
            a,b=pivot+offset,pivot+offset+2880
            clip=waveform(np.r_[sig[lo:a],sig[b:hi]],.963,1600)
            if clip:print('skip',offset,rec.decode(clip),flush=True)
