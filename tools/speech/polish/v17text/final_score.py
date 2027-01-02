"""Sanity-check the archive entry point and replay only the optional editing mode."""
from pathlib import Path
import sys


def run(work,out):
    sys.path[:0]=[str(out),str(out/'model')]
    import release17 as ship
    import transfer17 as fixed
    import bench_text_score as b
    from bench_text import digest
    import refined17

    summary,panels,meta,details,changes={},{},{},{},{}
    opening=b.read(out/'scores-text.json')
    base=b.read(out/'replay-text.json')
    assert ship.Editor is refined17.Editor
    assert all(digest((out if (out/k).exists() else out/'model')/k)==value for k,value in base['release'].items())
    scripts={name:digest(out/name) for name in ('release17.py','refined17.py','explicit_release.py','dialogue17.py','transfer17.py')}
    assert scripts['transfer17.py']==b.read(out/'transfer-test.json')['models']['transfer']['transfer']

    def apply(rows,key):
        for row in rows:
            x=row['input']
            y=ship.revise(None,x)[0]
            earlier=fixed.revise(None,x)[0]
            if key=='transfer':
                assert earlier==row['output']['transfer']
            if y!=earlier:
                assert y==x
                changes[key]=changes.get(key,0)+1
            row['output']['shipped']=y
            row['ms']={}
        return rows
    def measure(rows):
        return {v:b.metric(rows,v) for v in ('asr','1.7-revision','shipped','4B')}

    for key in b.WRITTEN+b.VOICE:
        modes,info=b.read_panel(work,key,meta)
        assert info['inputs']==opening['inputs'][key]['inputs']
        if key=='guard':
            rows=apply(modes['text'],key)
            for r in rows:
                r['output']['text-revision']=r['output']['shipped']
            guard={k:v['text-revision'] for k,v in b.guard(rows)['summary'].items()}
        elif key in b.WRITTEN:
            panels[key]=apply(modes['text'],key)
        else:
            panels[key]={src:apply(rows,key) for src,rows in modes.items()}
    for key in ('confirm','dialogue','transfer'):
        path=out/('confirm-text.json' if key=='confirm' else key+'-test.json')
        panels[key]=apply(b.read(path)['rows'],key)

    for key,rows in panels.items():
        if key in b.VOICE:
            continue
        summary[key]={k:measure(sub) for k,sub in b.sections(rows).items()}
        details[key]=[dict(group=r['group'],draft=r['input'],expected=r['expected'],
                       output={v:r['output'][v] for v in ('1.7-revision','shipped','4B')})
                      for r in rows if r['group'] in ('revision','preserve')]
        if 'revision' in summary[key]:
            print(key,{k:[v['exact'] for v in summary[key][k].values()] for k in ('revision','preserve') if k in summary[key]})
    for key,members in opening['groups'].items():
        summary[key]={s:measure([r for p in members for r in panels[p][s]]) for s in ('small','large')}
    print('Guard',guard['all'],'vetoes',changes)
    b.save(out/'final-revision.json',dict(guard=guard,summary=summary,rows=details,vetoes=changes,scripts=scripts))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Integrity checks require assertions')
    run(*map(Path,sys.argv[1:]))

