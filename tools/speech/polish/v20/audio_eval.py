"""Content-only replay of identical Qwen drafts. Model choices and extra decodes run live.
Use timing_eval.py, which never reuses a draft, for latency comparisons.
"""
import sys,hashlib,time,os
from pathlib import Path
import json
from field19 import raw,load,save,digest,fingerprint
from types import SimpleNamespace

def paths(w,key):
    doc=w/('audio'+key)/'manifest.json'
    p=w/('draft'+key+'.json')
    return doc,p

def get(w,key,wait=False):
    doc,p=paths(w,key)
    start=time.monotonic()
    while True:
        if doc.is_file() and p.is_file():
            rows=load(doc);items=load(p)
            if len(rows)==len(items):break
        if not wait or time.monotonic()-start>1200:raise ValueError('Incomplete panel '+key)
        time.sleep(2)
    assert all(a['sha256']==b['sha256'] for a,b in zip(rows,items,strict=True))
    return rows,items

def text_control(w,root,say,parent,keys):
    from baseline19 import say as call
    a=SimpleNamespace(parent=parent,work=w,root=w/'sayit-bin',sayit=say)
    for key in keys:
        dst=w/'numbers'/('4B-'+key+'.json')
        if dst.is_file():continue
        rows,base=get(w,key,True)
        values,meta=call(a,[item['text'] for item in base])
        out=[dict(text=t['text'])for t in values]
        save(dst,dict(meta=meta,primary=fingerprint(base),source=fingerprint(rows),results=fingerprint(out),items=out))
        print(key,len(out),flush=True)

def run(w,root,say,parent,version,tag,keys):
    if version=='4B':
        return text_control(w,root,say,parent,keys)
    sys.path[:0]=[str(root),str(root/'model')]
    import torch
    torch.set_num_threads(3)
    torch.cuda.set_per_process_memory_fraction(.24)
    from polish19 import Editor
    import audio19
    ed=Editor(root/'model',backend='cuda',threads=4)
    ed.warm();ed.semantic.load()
    assert ed.edition==version and ed.semantic.provider.device=='cuda'
    print(ed.edition,ed.semantic.provider.name,flush=True)
    meta=dict(version=version,checkpoint=ed.config['checkpoint'],code=identity(root))
    with audio19.Recognizer(say/'runtime-2.2.1',say)as net:
        assert 'Vulkan' in net.backend
        direct=net.transcribe
        def transcribe(pcm):
            if pcm==original:
                return initial['text'],initial['flags']
            return direct(pcm)
        net.transcribe=transcribe
        for key in keys:
            target=w/'numbers'/(tag+'-'+key+'.json')
            rows,items=get(w,key,True)
            source=fingerprint(rows);primary=fingerprint(items)
            out=[]
            if target.exists():
                old=load(target)
                assert old['meta']==meta and old['primary']==primary and old['source']==source
                out=old['items']
                assert old['results']==fingerprint(out)
            start=time.monotonic()
            for row,initial in zip(rows[len(out):],items[len(out):],strict=True):
                original=raw(w,row)
                x,y,a=audio19.recognize(ed,original,net)
                assert x==initial['text'] or not x and a.get('silent')
                assert not a.get('incompleteCheck') and not any(v and 'fallback' in k.lower()for k,v in a.items())
                out.append(dict(text=y,trace=a))
                if len(out)%100==0 or len(out)==len(rows):
                    save(target,dict(meta=meta,primary=primary,source=source,results=fingerprint(out),items=out))
                    print(key,len(out),round(time.monotonic()-start,1),flush=True)
            assert identity(root)==meta['code']

def identity(root):
    return fingerprint({p.relative_to(root).as_posix():digest(p) for p in sorted(root.rglob('*.py'))})

if __name__=='__main__':
    run(*map(Path,sys.argv[1:5]),sys.argv[5],sys.argv[6],sys.argv[7:])
