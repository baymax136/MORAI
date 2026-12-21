"""Same drafts and intent annotations across the local systems. No test strings enter runtime."""
import sys,json,time,hashlib,random
from pathlib import Path
from types import SimpleNamespace
HERE=Path(__file__).resolve().parent
sys.path.extend([str(HERE),str(HERE.parent/'tuning19')])
import written19 as inputs
from field19 import letters,load,save,digest,fingerprint
from intent17 import checks

def tests(suite):
    if suite=='legacy':
        inputs.HERE=HERE.parent/'tuning19'
        return [dict(row,book=k) for k in ['errand19','radio19'] for row in inputs.authored(k)]
    if suite=='new':
        inputs.HERE=HERE
        return inputs.authored('unseen20')
    if suite=='challenge':
        return load(HERE/'challenge.json')
    raise ValueError(suite)

def run(w,root,prior,say,ver,suite,tag):
    rows=tests(suite)
    args=SimpleNamespace(work=w,parent=prior,model=root,sayit=say,root=w/'sayit-bin',task=ver)
    folder=w/'text';folder.mkdir(exist_ok=True)
    dst=folder/(tag+'-'+suite+'.json')
    if dst.exists():raise FileExistsError(dst)
    if ver=='4B':
        from baseline19 import say as control
        batch,meta=control(args,[z['input'] for z in rows])
        items=[dict(text=z['text'],revision=z['text'],ms=z['ms']) for z in batch]
    else:
        import torch
        torch.set_num_threads(3)
        torch.cuda.set_per_process_memory_fraction(.17)
        if ver=='1.8':
            editor,revise,meta=inputs.load_editor(args)
        else:
            sys.path[:0]=[str(root),str(root/'model')]
            from polish19 import Editor,revise
            editor=Editor(root/'model',threads=4,backend='cuda')
            editor.warm();editor.semantic.load()
            assert editor.semantic.provider.device=='cuda' and editor.edition==ver
            meta=dict(version=editor.edition,checkpoint=editor.config['checkpoint'],code=digest(root/'polish19.py'),
                      backend=editor.semantic.provider.name)
        print(tag,meta,flush=True)
        items=[]
        for i,z in enumerate(rows):
            x=z['input'];ctx=z.get('context','')
            t=time.monotonic()
            y,flags=editor.analyze(x,context=ctx)
            ms=(time.monotonic()-t)*1000
            alt,info=revise(editor,x,context=ctx) if ctx else revise(editor,x)
            assert not any(v and 'fallback' in k.lower() for trace in (flags,info)for k,v in trace.items())
            items.append(dict(text=y,flags=flags,revision=alt,rev=info,ms=round(ms,2)))
            if len(items)%200==0:print(tag,i+1,flush=True)
    assert len(items)==len(rows)
    save(dst,dict(meta=meta,n=len(rows),inputs=fingerprint(rows),outputs=fingerprint(items),items=items))
    print(tag,suite,len(items),flush=True)

if __name__=='__main__':run(*map(Path,sys.argv[1:5]),*sys.argv[5:])
