"""Record internal scores on development text. Results are never distributed."""
import sys,time
from pathlib import Path
w,root=map(Path,sys.argv[1:3])
sys.path[:0]=[str(Path(__file__).resolve().parent),str(root),str(root/'model')]
from textbench import tests
from field19 import load,save
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.13)
from polish19 import Editor
from meaning20 import probe,blocked
ed=Editor(root/'model',backend=sys.argv[3] if len(sys.argv)>3 else 'cuda',threads=4);ed.warm()
items=[]
for i,z in enumerate(tests('legacy')):
    x=z['input'];y=z['expected']
    if z['group']=='revision':items.append({});continue
    items.append(dict(stop=bool(blocked(x,'',())),probes=probe(ed,x)))
    if i%200==0:print(i,flush=True)
save(w/'surface20.json',items)
print(len(items))
