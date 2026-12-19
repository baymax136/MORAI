"""Measured end-to-end semantic decisions on development utterances, not forced choice."""
from collections import Counter, defaultdict
from pathlib import Path
import sys
from bundle16 import read, write
from pairs17 import make
from seventeenth import Editor
from recovery16 import Recovery as Old
from phonetic13 import clean


def compare(w,old,release,real):
    editor=Editor(release/'model',backend='cuda')
    model=editor.semantic.load()
    prev=Old(old/'model',read(old/'model/generator.json'),3,editor.index,'cuda').load()
    rows,_=make(w,old,model.vocab,real)
    ref={}
    items=[]
    for x,y,i,j,k,tag in rows['dev']:
        kind = ('gap4-8' if tag.startswith('gap') and int(tag[-1])>=4 else tag)
        if tag.startswith('asr-'):
            kind='asr'
        else:
            ref[y]=y
        items.append((kind,x,y))
    items += [('keep',x,y) for x,y in ref.items()]
    results={}
    for name,obj in [('1.6',prev),('1.7',model)]:
        groups=defaultdict(Counter)
        for tag,x,y in items:
            trace=Counter()
            out=obj.repair(x,trace)
            count=groups[tag]
            count.update(n=1,edited=int(out!=x),match=int(out==y),wrongEdit=int(out!=y and out!=x),
                         textRestored=trace['textRestored'],contrastEdits=trace['contrastEdits'])
        results[name]=groups
        print(name,dict(groups),flush=True)
    write(release/'development.json',results)


if __name__=='__main__':
    compare(*map(Path,sys.argv[1:4]),'--asr' in sys.argv)

