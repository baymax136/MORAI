"""Run only the new explicit finalizer, retain the frozen initial report unchanged."""
import json,sys
from collections import Counter
from pathlib import Path
from time import perf_counter
from written18 import bt,sc,score,sections,RELEASE
from review18 import payload

FINAL='f0072dac54394caa34ded47c2bc356a2320af329136d91aaa85c9ebe9f32a0dc'


def run(work,root):
    src=root/'written18.json'
    report=bt.read(src)
    meta=report['models']['1.8']
    assert meta['scripts']==RELEASE and all(bt.digest(root/k)==v for k,v in RELEASE.items())
    assert bt.digest(root/'final18.py')==FINAL
    assert bt.script_identity(root/'model','1.8')==meta['model']
    assert all(report['historyChecks'].values())
    sys.path[:0]=[str(root),str(root/'model')]
    from delivery18 import Editor,revise
    editor=Editor(root/'model',backend='cuda')
    editor.warm()
    editor.semantic.load()
    assert editor.semantic.provider.device=='cuda' and editor.config['checkpoint']==meta['checkpoint']
    label='1.8-revision'
    result=dict(initial=bt.digest(src),policy=FINAL,delivery=bt.digest(root/'delivery18.py'),
                checkpoint=meta['checkpoint'],summary={},changes={})
    for name,rows in report['panels'].items():
        values={}
        for i,r in enumerate(rows):
            x=r['input']
            start=perf_counter()
            out,trace=revise(editor,x)
            r['ms'][label]=round(1000*(perf_counter()-start),3)
            if out!=r['output'][label]:
                values[i]=dict(before=r['output'][label],after=out)
            r['output'][label]=out
            if 'patterns' in r:
                facts,resolved=sc.checks(out,r['patterns'],r['obsolete'])
                r['facts'][label]=facts
                r['resolved'][label]=resolved
        result['changes'][name]=values
        result['summary'][name]={k:score(v,label) for k,v in sections(rows,name).items()}
        report['summary'][name]['all'][label]=result['summary'][name]['all']
        print(name,len(values),{k:v['exact'] for k,v in result['summary'][name].items() if k in ('revision','preserve')},flush=True)
    guard=Counter()
    reference=Counter()
    seen={}
    for row in bt.written('guard',None):
        x,y=row['input'],row['expected']
        if x not in seen:
            seen[x]=revise(editor,x)[0]
        import release17
        for z,c in ((seen[x],guard),(release17.resolve(x),reference)):
            c.update(n=1,preserved=int(sc.LOCK.findall(x)==sc.LOCK.findall(z)),
                     exact=int(z==y if row['group']=='literal' else sc.key(z)==sc.key(y)))
    result.update(guard=guard,release17guard=reference)
    print(guard,reference)
    assert guard['preserved']==736 and len(seen)==700
    followup=bt.read(root/'confirm18.json')
    assert followup['models']['final']['final']==FINAL
    rows=followup['rows']
    result['confirmChanges']={}
    for i,r in enumerate(rows):
        out,_=revise(editor,r['input'])
        if out!=r['output']['final']:
            assert out==r['input']
            result['confirmChanges'][i]=dict(before=r['output']['final'],after=out)
        r['output'][label]=out
        r['facts'][label],r['resolved'][label]=sc.checks(out,r['patterns'],r['obsolete'])
    result['confirm']={k:score(v,label) for k,v in sections(rows,'confirm18').items()}
    print('confirmation',result['confirm']['revision'],result['confirm']['preserve'])
    data=json.dumps(payload(report),ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')
    template=Path(__file__).with_name('review18.html').read_text('utf8')
    template=template.replace('1.8 全新盲测','1.8 改口修订后回放').replace('本轮盲测','修订回放').replace('rev=false,model=4,prior=1','rev=true,model=5,prior=2')
    (root/'replay.html').write_text(template.replace('__ROWS__',data),encoding='utf8')
    bt.save(root/'recheck18.json',result)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    run(*map(Path,sys.argv[1:]))

