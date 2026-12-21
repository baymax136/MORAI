"""Inspect development-set proposal rejection, without using answers for inference."""
from pathlib import Path
import sys
w,root=map(Path,sys.argv[1:3])
sys.path[:0]=[str(Path(__file__).resolve().parent),str(root),str(root/'model')]
from field19 import load,save
from textbench import tests
from polish19 import Editor
from meaning20 import blocked,probe
from textguard19 import masked
from phonetic13 import clean
from lexical19 import frequency
import torch
torch.set_num_threads(4)
ed=Editor(root/'model',backend='cpu',threads=5);ed.warm()
rows=tests('legacy')
prior=load(w/'text/p19-legacy.json')['items']
for i,(row,v) in enumerate(zip(rows,prior)):
    if not v['flags'].get('keepEvidence'):continue
    x=row['input']
    y,info=ed._locked_analyze(x)
    values=[]
    for k,(a,b) in enumerate(zip(x,y)):
        if a==b or len(x)!=len(y):continue
        j=len(clean(x[:k]))
        m=masked(ed,x,k,b)
        values.append((a+b,round(float(ed.index.distance(a,b)),1),frequency(ed,clean(x),j),frequency(ed,clean(y),j),None if not m else tuple(round(z,1)for z in m)))
    print(i,row['group'],x,values,y==row['expected'],flush=True)
