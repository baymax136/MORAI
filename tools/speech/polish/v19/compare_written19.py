"""Strict exact, gap recovery and separate fact/withdrawal checks for written prompts."""
from collections import Counter
from pathlib import Path
from written19 import tests
from field19 import load,save,letters,fingerprint,digest
from score17 import align,exact_span,reference_gaps
from intent17 import checks

MODES=('1.8','4B','1.9','1.8-preview','1.9-preview')


def outputs(args,name):
    rows=tests(args.parent,name)
    proof=dict(content=fingerprint(rows),inputs=fingerprint([r['input'] for r in rows]))
    for row in rows:
        row.update(output={},id=len(row))
    for label in ['1.8','4B','1.9']:
        path=args.work/'written'/(args.version if label=='1.9' else 'previous')/(name+'-'+label+'.json')
        data=load(path)
        assert data['data']==proof['content'] and data['outputs']==fingerprint(data['results'])
        proof[label]=dict(outputs=data['outputs'],info=data['info'])
        for i,(r,z) in enumerate(zip(rows,data['results'],strict=True)):
            r['id']=i
            r['output'][label]=z['text']
            if label!='4B':
                r['output'][label+'-preview']=z['revision']
    return rows,proof


def measure(rows,label):
    c=Counter()
    for r in rows:
        y=r['output'][label]
        ref,raw,hyp=map(letters,(r['expected'],r['input'],y))
        before,src,_=align(ref,raw)
        edits,idx,_=align(ref,hyp)
        c.update(n=1,characters=len(ref),edits=edits,clean=int(not before),exact=int(not edits),
                 rawExact=int(y==r['expected']),identical=int(y==r['input']),damaged=int(not before and bool(edits)),
                 changed=int(raw!=hyp),better=int(before>edits),worse=int(edits>before))
        if r['group'].startswith('gap'):
            if 'interval' not in r:
                spans=list(reference_gaps(dict(r,group='legacy'),src))
            else:
                spans=reference_gaps(r,src)
            c.update(intervals=len(spans),recovered=sum(exact_span(idx,a,b) for a,b in spans))
        if 'patterns' in r:
            facts,resolved=checks(y,r['patterns'],r.get('obsolete'))
            c.update(scored=1,facts=int(facts),resolved=int(resolved),attemptedWrong=int(raw!=hyp and not resolved))
    return dict(c,cer=round(100*c['edits']/max(1,c['characters']),3))


def tables(rows,print_all=False):
    keys={'all':list(rows)}
    for r in rows:
        g=r['group']
        keys.setdefault(g,[]).append(r)
        if g.startswith('gap'):
            keys.setdefault('gaps',[]).append(r)
        if g=='revision' and r.get('category'):
            keys.setdefault('revision/'+r['category'],[]).append(r)
        if letters(r['input'])==letters(r['expected']):
            keys.setdefault('unchanged',[]).append(r)
    stats={k:{label:measure(part,label) for label in MODES} for k,part in keys.items()}
    for k in ['gaps','semantic','unchanged','revision','preserve']+([k for k in keys if k.startswith('revision/')] if print_all else []):
        if k not in stats:
            continue
        row=stats[k]
        print(k,len(keys[k]),end=' ')
        for label in (['1.8-preview','4B','1.9-preview'] if k.startswith('revision') or k=='preserve' else ['1.8','4B','1.9']):
            s=row[label]
            print(label,'/'.join(str(s.get(v,0)) for v in ('exact','resolved','attemptedWrong','worse')),end=' ')
        print()
    return stats


def report(args):
    result={}
    snapshots={}
    for name in args.panels:
        print(name)
        rows,proof=outputs(args,name)
        stats=tables(rows,name.endswith('19'))
        if name.endswith('19'):
            proof['lock']=load(args.work/'written'/(name+'.lock.json'))
        for label in ('1.8','4B','1.9'):
            assert snapshots.setdefault(label,proof[label]['info'])==proof[label]['info']
        # The reviewed text fixtures are authored. Real speech is only reported in aggregate.
        result[name]=dict(proof=proof,metrics=stats,examples=rows if name.endswith('19') else None)
    if args.output:
        save(args.output,dict(panels=result,scoring=digest(Path(__file__))))
