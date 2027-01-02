"""Supplementary single Han deletion and orthographic sensitivity checks.

Do not change the reference or the primary metric. Also score an explicitly
labelled sensitivity analysis stripping every 儿 from both sides, which
can remove real lexical characters too. The second ablation switches off
only our final rhotic insertion, keeping all other edit decisions.
"""
from collections import Counter
from itertools import groupby
from pathlib import Path
import argparse
from field19 import letters,digest,load,save,fingerprint
from score19 import LABELS,HAN,paired_data,RESERVE
from score17 import align,exact_span
from bench19 import NEW


def gaps(idx,ref):
    a=0
    for lost,sub in groupby(idx,key=lambda t:t==-1):
        b=a+sum(1 for _ in sub)
        if lost and HAN.fullmatch(ref[a:b]):
            cat='multi' if b>a+1 else 'er' if ref[a]=='儿' else 'one'
            yield a,b,cat
        a=b
    assert a==len(ref)


def count(rows):
    notes=Counter()
    data={k:Counter()for k in (*LABELS,'noRhoticPatch')}
    for row in rows:
        x=letters(row['input'])
        y=letters(row['expected'])
        d,idx,_=align(y,x)
        sites=list(gaps(idx,y))
        extras=row['audit']
        vals={name:letters(s)for name,s in row['output'].items()}
        assert x==vals['Qwen'] and set(vals)==set(LABELS)
        a=vals['auto']
        if extras.get('rhoticPatch'):
            j=extras['position']
            assert extras['added']==1 and a==x[:j]+'儿'+x[j:]
            vals['noRhoticPatch']=x
        else:
            vals['noRhoticPatch']=a
        notes.update(n=1,characters=len(y),withoutEr=len(y.replace('儿','')),exactInputs=int(d==0),
                     withEr=int('儿'in y),withSingle=int(any(k!='multi'for _,_,k in sites)))
        notes.update(k for _,_,k in sites)
        notes.update({k:int(bool(extras.get(k))) for k in
                     ('rhoticPatch','weakWord','localizedTempo','verifiedJoin','manual','reviewMs','accepted')})
        for label,p in vals.items():
            new,path,_=align(y,p)
            secondary=align(y.replace('儿',''),p.replace('儿',''))[0]
            c=data[label]
            c.update(errors=new,errorsWithoutEr=secondary,worse=int(new>d),better=int(new<d),
                     harmedClean=int(d==0 and new>0),exact=int(new==0),changed=int(x!=p),
                     equalDistanceChanges=int(x!=p and d==new))
            for l,h,k in sites:
                fixed=exact_span(path,l,h)
                c[k]+=int(fixed)
                c[k+'WithNeighbors']+=int(fixed and exact_span(path,max(l-2,0),min(h+2,len(y))))
                c[k+'Better']+=int(fixed and new<d)
    return notes,data


def report(pairs):
    common=Counter()
    methods={k:Counter()for k in (*LABELS,'noRhoticPatch')}
    for notes,stats in pairs:
        common.update(notes)
        for k in stats:
            methods[k].update(stats[k])
    for c in methods.values():
        for key in ('one','er','multi'):
            assert c[key+'WithNeighbors']<=c[key]<=common[key]
        c['cer']=round(100*c['errors']/max(1,common['characters']),5)
        c['cerWithoutEr']=round(100*c['errorsWithoutEr']/max(1,common['withoutEr']),5)
    return dict(counts=dict(common),scores={k:dict(v)for k,v in methods.items()})


def run(args):
    from additional19 import PANELS
    from arraysets19 import SINGLE
    from completion19 import ROOT
    proof=load(args.audit)
    assert proof['final']==digest(args.lock)
    assert proof['additionalEvaluators']['singles19']==digest(Path(__file__))
    policy=load(args.lock)['policy']
    assert policy['evaluators']['score19']==digest(ROOT/'score19.py')
    groups={'archive':['archive'],'initial':[*NEW,'pause19',*RESERVE],
            'new':list(PANELS),'newArray':[SINGLE]}
    stats={}
    hashes={}
    for tag,keys in groups.items():
        for key in keys:
            assert key not in stats
            rows,meta=paired_data(args.work,args.version,key)
            assert (meta['model'],meta['files'],meta['script'])==(
                policy['model'],policy['files'],policy['evaluators']['bench19'])
            if tag in ('new','newArray'):
                unit=proof['reserve' if tag=='new' else 'rooms']['paired'][key]
                assert all(unit[k]==meta[k]for k in ('inputs','observations','audio'))
                assert all(unit['outputs'][k]==meta['predictions'][k]for k in ('4B','1.8'))
            stats[key]=count(rows)
            hashes[key]=fingerprint(meta)
            print(key,stats[key][0]['n'],stats[key][0]['er'],stats[key][0]['one'],flush=True)
    groups['oldMain']=groups['archive']+groups['initial']
    panels={tag:report([stats[k] for k in keys])for tag,keys in groups.items()}
    assert panels['oldMain']['counts']['n']==12709
    assert panels['new']['counts']['n']==5200
    summary=dict(audit=digest(args.audit),evaluation=digest(Path(__file__)),
                 groups=groups,panels=panels,paired=hashes)
    if args.output.exists():
        assert load(args.output)==summary
    else:
        save(args.output,summary)
    print('ok',digest(args.output))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('version')
    for k in ('lock','audit','output'):
        p.add_argument(k,type=Path)
    run(p.parse_args())
