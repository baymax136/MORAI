"""Find unambiguous repeated lexical readings and inspect contextual margins."""
import sys,re
from pathlib import Path
w,root=map(Path,sys.argv[1:3])
sys.path[:0]=[str(Path(__file__).resolve().parent),str(root),str(root/'model')]
from textbench import tests
from field19 import load
from meaning20 import blocked,CAUTION,INSCRIPTION,near_name
from textguard19 import masked
from polish19 import Editor
import torch
torch.set_num_threads(3)
ed=Editor(root/'model',backend='cpu',threads=4);ed.warm()
base=load(w/'text/cA-legacy.json')['items']
for i,(row,out)in enumerate(zip(tests('legacy'),base)):
    x=row['input'];y=row['expected']
    if out['text']!=x and row['group']!='semantic':continue
    if row['group']=='revision' or INSCRIPTION.search(x) or CAUTION.search(x):continue
    for p in range(2,len(x)-1):
        for j in range(p-2):
            a=x[j:j+2];b=x[p:p+2]
            if not re.fullmatch('[一-鿿]+',a+b) or a==b:continue
            if not re.search('[，。；,！？]',x[j+2:p]):continue
            if any(ed.index.distance(q,z)!=0 for q,z in zip(a,b)):continue
            mask=[tuple(round(l,2)for l in masked(ed,x,p+k,a[k])) for k in range(2)if b[k]!=a[k]]
            print(i,row['group'],x[:44],a,b,mask,'ok' if a==y[p:p+2] else 'risk','stop' if blocked(x,'',())else '',flush=True)
