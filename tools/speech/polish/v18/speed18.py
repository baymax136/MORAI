"""Serial warm single-request latency, output equivalence and field preservation."""
from collections import Counter,defaultdict
from pathlib import Path
from time import perf_counter
import hashlib,json,sys
from written18 import history,bt,sc,RELEASE
from score17 import timing


def run(work,root):
    sys.path[:0]=[str(root),str(root/'model')]
    from polish18 import Editor,revise
    assert all(bt.digest(root/k)==v for k,v in RELEASE.items())
    rows=history()['blind']
    previous=bt.read(work/'written18-blind-1.8.json')
    assert previous['inputs']==bt.fingerprint({str(i):r['input'] for i,r in enumerate(rows)})
    editor=Editor(root/'model',backend='cuda',threads=4)
    editor.warm()
    editor.semantic.load()
    assert editor.semantic.provider.device=='cuda'
    assert previous['worker']['checkpoint']==editor.config['checkpoint']
    assert previous['worker']['model']==bt.script_identity(root/'model','1.8')
    def infer(x):
        y,trace=editor.analyze(x)
        assert not any(v and k.lower().endswith('fallback') for k,v in trace.items()),trace
        return y
    for r in rows[:6]:
        infer(r['input'])
    times=[]
    changed=0
    for i,r in enumerate(rows):
        start=perf_counter()
        y=infer(r['input'])
        times.append((perf_counter()-start)*1000)
        changed+=int(y!=previous['answers'][str(i)]['text'])
    summary=dict(timing(times),changedOutputs=changed)
    print(summary,flush=True)
    assert changed==0
    groups=defaultdict(lambda:defaultdict(Counter))
    tests=bt.written('guard',None)
    cache={}
    for r in tests:
        x,y=r['input'],r['expected']
        if x not in cache:
            cache[x]=(infer(x),revise(editor,x)[0])
        for k,z in zip(('1.8','1.8-revision'),cache[x]):
            same=(z==y if r['group']=='literal' else sc.key(z)==sc.key(y))
            for tag in ('all',r['group']):
                groups[tag][k].update(n=1,preserved=int(sc.LOCK.findall(x)==sc.LOCK.findall(z)),exact=int(same))
    items=[(r['group'],r['input'],r['expected']) for r in tests]
    guard=dict(n=len(items),distinct=len(cache),summary=groups,
               casesSHA256=hashlib.sha256(json.dumps(items,ensure_ascii=False).encode()).hexdigest())
    print(groups['all'])
    assert len(items)==736 and len(cache)==700
    bt.save(root/'speed18.json',dict(summary=summary,guard=guard,identity=previous['worker'],inputs=previous['inputs']))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    run(*map(Path,sys.argv[1:]))

