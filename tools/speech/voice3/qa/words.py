"""Compare on the older text-only regression. Inputs are always literal drafts."""
from collections import defaultdict,Counter
from pathlib import Path
import sys,json
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from compare import baseline,Decoder,SAYIT,Editor,build_id


def cases(work,root,legacy=False):
    old=HERE.parents[1]/'polish'
    sys.modules.pop('compare',None)  # v15 has its own compare.py
    sys.path[:0]=[str(work/'dependencies'),str(old/'v17text')]+[str(old/f'v{i}') for i in range(20,6,-1)]+[str(old),str(root/'morai-polish/runtime')]
    import written19
    if legacy:
        written19.HERE=old/'tuning19'
        return [dict(r,book=key) for key in ('errand19','radio19') for r in written19.authored(key)]
    written19.HERE=old/'v20'
    return written19.authored('unseen20')


def evaluate(work,root,tag,legacy=False):
    rows=cases(work,root,legacy)
    prefix=tag+('-legacy' if legacy else '')
    stamp=build_id(tag)
    from intent17 import checks
    from bench17 import letters,fingerprint
    with (Decoder(root,SAYIT) if tag=='sayit' else Decoder(root)) as model:
        proc=Editor(model)
        if tag=='voice': proc.warm()
        out=[]
        for row in rows:
            r=baseline(model,row['input']) if tag=='sayit' else proc.write(row['input'])
            out.append(r)
            if not len(out)%50: print(tag,len(out),flush=True)
    stats=defaultdict(Counter)
    for r,v in zip(rows,out,strict=True):
        group=r['group']
        mode='gap' if group.startswith('gap') else group
        x,y,z=map(letters,(r['input'],r['expected'],v['text']))
        d=stats[mode]
        d.update(dict(n=1,correct=int(z==y),changed=int(z!=x),unchanged=int(z==x),
                      changedWrong=int(z!=x and z!=y),review=int(v['mode']=='review')))
        if group=='revision':
            facts,ok=checks(v['text'],r['patterns'],r['obsolete'])
            d.update(dict(facts=int(facts),resolved=int(ok)))
    assert stamp==build_id(tag)
    summary=dict(tag=stamp,n=len(rows),inputs=fingerprint(rows),outputs=fingerprint(out),stats=stats)
    (work/(prefix+'-words.json')).write_text(json.dumps(summary,indent=2),'utf8')
    (work/(prefix+'-answers.json')).write_text(json.dumps(out,ensure_ascii=False),'utf8')
    print(json.dumps(stats,ensure_ascii=False))


if __name__=='__main__':
    evaluate(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3],'--legacy' in sys.argv[4:])
