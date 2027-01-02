"""Functional non-GPU smoke test for an isolated portable deployment."""
import sys
from pathlib import Path
root=Path(sys.argv[1]);sys.path[:0]=[str(root),str(root/'model')]
from polish19 import Editor,revise
ed=Editor(root/'model',threads=4,backend='cpu')
ed.warm();ed.semantic.load()
print(ed.edition,ed.config['version'],flush=True)
assert ed.edition=='2.0'
for x in ['让小陈做记录，小陈改成小赵。','这次访问的目地是开会。','今天要保留这个专用名。','麻烦把蓝色书包带回来，哦不，是红色的。','她们村为何会长出这么多青苔？','你先去北门，不是北门，是西门，记得带伞。']:
    a,f=ed.analyze(x);b,g=revise(ed,x)
    print(x,a,b,flush=True)
    assert all(not v or 'fallback' not in k.lower()for z in (f,g)for k,v in z.items())
print('ok')
