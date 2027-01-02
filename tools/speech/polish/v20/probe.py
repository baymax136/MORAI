"""Development diagnostics only. Never imports a reference into the editor."""
import sys,time,json,re,hashlib
from pathlib import Path
from collections import Counter
import numpy as np
from field19 import raw,load,save,letters
from score17 import align,omissions,exact_span
from score19 import HAN
w,root,say=map(Path,sys.argv[1:4])
sys.path[:0]=[str(root),str(root/'model')]
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.20)
from polish19 import Editor
from language19 import Recognizer
from audio18 import views
from phase19 import waveform,clean_wave
from listen19 import candidates
from alignment19 import runs

def inspect(t,x,y):
    ref=letters(y)
    u,h,m=t.hypotheses(x)
    path=' '.join(t.alphabet.names[z.phone]for z in t.events)
    a=t.likelihood(x);b=t.likelihood(y)
    return dict(n=len(u),e=len(t.events),m=len(m),ph=path,holes=[[v.a,v.b,v.missing,v.before,v.after,
          ''.join(t.alphabet.names[z.phone]+' 'for z in t.events[v.u:v.v])]for v in h if v.missing>=1 and v.b-v.a<4][:10],
          delta=None if a is None or b is None else round(b-a,1),review=len(candidates(t,x)))

with Recognizer(say/'runtime-2.2.1',say)as rec:
    ed=Editor(root/'model',threads=4,backend='cuda')
    for key in sys.argv[4:]:
        assert key in ['16','09','08','23','07','02','M','D']
        rows=load(w/('audio'+key)/'manifest.json')
        base=load(w/('draft'+key+'.json'))
        out=[]
        for i,(r,t) in enumerate(zip(rows,base,strict=True)):
            x=t['text'];y=letters(r['expected'])
            dist,idx,_=align(y,letters(x))
            spans=[(l,b)for l,b in omissions(idx)if HAN.fullmatch(y[l:b])]
            if not spans:continue
            wave=raw(w,r)
            T=ed.acoustic(say,wave)
            brief=inspect(T,x,y)
            alt=[rec.decode(v)for v in list(views(wave))[1:]]
            a=np.frombuffer(wave,'<i2')
            for j,(speed,pad)in enumerate(((1,4200),(.915,800),(.985,2300),(1.058,2200))):
                pcm=waveform(a,speed,pad)
                alt.append((rec.mandarin if j%2==0 else rec.decode)(pcm) if pcm else '')
            seen=[]
            for l,b in spans:
                hits=[j for j,p in enumerate(alt)if exact_span(align(y,letters(p))[1],l,b)]
                value=letters(x)
                loc=next((j for j,v in enumerate(idx[b:],b) if v>=0),len(idx))
                loc=idx[loc]if loc<len(idx)else len(value)
                scored=T.likelihood(value[:loc]+y[l:b]+value[loc:])
                init=T.likelihood(value)
                gain=round(scored-init,2)if scored is not None and init is not None else None
                seen.append([l,b,hits,gain])
                print(key,i,l,b,hits,gain,brief['n'],brief['e'],brief['review'],flush=True)
            out.append(dict(i=i,x=x,y=y,seen=seen,alt=alt,brief=brief))
            save(w/('inspect'+key+'.json'),out)
        print('complete',key,len(out),flush=True)
