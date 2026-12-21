"""Evaluate only the uncommitted clause of a text turn. No ASR or output reuse."""
from pathlib import Path
import sys,collections,time
HERE=Path(__file__).resolve().parent
w,root=map(Path,sys.argv[1:3]);tag=sys.argv[3]
sys.path[:0]=[str(root),str(root/'model'),str(HERE)]
from field19 import letters,load,save,fingerprint
from followtest19 import split
from textbench import tests
from polish19 import Editor
import torch
torch.set_num_threads(3);torch.cuda.set_per_process_memory_fraction(.16)
ed=Editor(root/'model',threads=4,backend='cuda')
ed.warm();ed.semantic.load()
assert ed.semantic.provider.device=='cuda'
result={}
for suite in ['new','legacy']:
    inp=[p for row in tests(suite)if (p:=split(row))]
    records=[]
    for kind,prev,x,y in inp:
        a,info=ed.analyze(x,context='')
        b,extra=ed.analyze(x,context=prev)
        assert not any(v and 'fallback' in k.lower()for flags in [info,extra]for k,v in flags.items())
        records.append(dict(kind=kind,without=letters(a)==letters(y),withPrior=letters(b)==letters(y),
                            held=b==x,changed=letters(a)!=letters(b),risk=b!=x and letters(b)!=letters(y)))
    result[suite]=dict(n=len(inp),inputs=fingerprint(inp),items=records)
    save(w/'text'/('context-'+tag+'.json'),result)
    print(tag,suite,len(records),flush=True)
