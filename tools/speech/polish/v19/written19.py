"""Authored tests. Freeze paired inputs, run each installation in a separate process."""
import sys,re,argparse,random
from pathlib import Path
from collections import Counter

HERE=Path(__file__).resolve().parent
NEW='blind19'
PRIOR=('blind18','confirm18','echo','dialogue','transfer')
REGISTRIES=['text-context','text-revision','round2/text-revision','round3/text-revision',
            'round4/text-revision','long/text-context']


def authored(name):
    from field19 import load,letters,h
    from intent17 import checks
    body=load(HERE/(name+'.json'))
    items=[]
    for key,entries in body.items():
        for j,z in enumerate(entries):
            if key in ('gaps','semantic'):
                left,part,right=re.split(r'[\[\]]',z)
                if key=='gaps':
                    assert 2<=len(part)<=8 and re.fullmatch('[一-鿿]+',part)
                    damaged,target=left+right,left+part+right
                    a=len(letters(left))
                    detail=dict(interval=[a,a+len(part)],width=len(part))
                    group='gap'+str(len(part))
                else:
                    a,b=part.split('|')
                    assert len(a)==len(b) and a!=b
                    damaged,target=left+a+right,left+b+right
                    detail={}
                    group='semantic'
                code=key+'-'+str(j)
                items.append(dict(pair=code,input=damaged,expected=target,group=group,**detail))
                items.append(dict(pair=code,input=target,expected=target,group='intact'))
            elif key in ('control','revNeg'):
                items.append(dict(group='preserve' if key=='revNeg' else 'contrast',input=z,expected=z))
            else:
                assert re.fullmatch('rev[A-Z]',key)
                text,target,positive,obsolete=z if isinstance(z,list) else z.split('|',3)
                required=positive.split(' ')
                assert checks(target,required,obsolete)==(True,True),(key,j,z)
                assert not checks(text,required,obsolete)[1],(key,j,z)
                items.append(dict(group='revision',category=key,input=text,expected=target,
                                  patterns=required,obsolete=obsolete))
    random.Random(191903).shuffle(items)
    assert len({h(r['input']) for r in items})==len(items)
    return items


def history(root):
    from field19 import load
    panels=load(root/'written18.json')['panels']
    panels['confirm18']=load(root/'confirm18.json')['rows']
    return {name:[{k:v for k,v in r.items() if k in ('input','expected','patterns','obsolete','group',
            'interval','pair','category','direction')} for r in rows] for name,rows in panels.items()}


def audit(work,root,name,rows):
    from field19 import h,load,digest,fingerprint,data
    from bench19 import NEW as speech,DEV
    pairs={h(z[k]) for z in rows for k in ('input','expected')}
    parts={k:set(sum(load(work/k/'registry.json').values(),[])) for k in REGISTRIES}
    if name!='blind19':
        parts['blind19']={h(r[k]) for r in authored('blind19') for k in ('input','expected')}
        parts['round5/text-revision']=set(sum(load(work/'round5/text-revision/registry.json').values(),[]))
    parts['dual4']=set(sum(load(work/'dual4/registry.json').values(),[]))
    parts['prior']={h(z[k]) for r in history(root).values() for z in r for k in ('input','expected')}
    parts['audio']={h(z['expected']) for key in speech+DEV+['pause19','pausedev'] for z in data(work,key)}
    overlaps={k:len(pairs&pool) for k,pool in parts.items()}
    if any(overlaps.values()):
        raise ValueError([(key,r['input']) for r in rows for key,pool in parts.items()
                          if {h(r[x]) for x in ('input','expected')}&pool])
    sizes=Counter(z['group'] for z in rows)
    return dict(task=digest(HERE/(name+'.json')),content=fingerprint(rows),counts=dict(sizes),overlap=overlaps,
                n=len(rows),hashes=len(pairs),inputs=fingerprint([z['input'] for z in rows]))


def tests(root,name):
    if name.endswith('19'):
        return authored(name)
    return history(root)[name]


def paired_manifest(args):
    from field19 import load,save,fingerprint
    result={}
    seen=set()
    for name in args.panels:
        rows=tests(args.parent,name)
        proofs=audit(args.work,args.parent,name,rows)
        from field19 import h
        hashes={h(z[k]) for z in rows for k in ('input','expected')}
        assert not (seen&hashes)
        seen.update(hashes)
        path=args.work/'written'/(name+'.lock.json')
        if path.exists():
            assert load(path)==proofs
        else:
            save(path,proofs)
        result[name]=proofs
        print(name,proofs,flush=True)
    return result


def load_editor(args):
    from bench19 import start,runtime
    if args.task=='1.8':
        from baseline19 import load18
        e,_,pkg=load18(args.parent)
        root=args.parent
    else:
        root=args.model
        e,_=start(root)
        import polish19 as pkg
    identity=runtime(root)
    return e,pkg.revise,dict(version=e.edition,checkpoint=e.config['checkpoint'],scripts=identity,
                             gpu=e.semantic.provider.name)


def run(args):
    if args.task!='4B':
        e,revise,meta=load_editor(args)
    from field19 import load,save,digest,fingerprint
    for name in args.panels:
        rows=tests(args.parent,name)
        signature=fingerprint(rows)
        if name.endswith('19'):
            assert signature==load(args.work/'written'/(name+'.lock.json'))['content']
        path=args.work/'written'/(args.version if args.task=='1.9' else 'previous')/(name+'-'+args.task+'.json')
        if path.exists():
            cached=load(path)
            assert cached['data']==signature and cached['outputs']==fingerprint(cached['results'])
            if args.task!='4B':
                assert cached['info']==meta
            continue
        print('start',args.task,name,len(rows),flush=True)
        if args.task=='4B':
            from baseline19 import say
            batch,meta=say(args,[r['input'] for r in rows])
            results=[dict(text=b['text'],revision=b['text']) for b in batch]
        else:
            results=[]
            for row in rows:
                x=row['input']
                y,trace=e.analyze(x)
                alt,review=revise(e,x)
                assert not any(v for z in (trace,review) for k,v in z.items() if 'fallback' in k.lower())
                results.append(dict(text=y,revision=alt))
                if len(results)%100==0:
                    print(name,len(results),flush=True)
        assert len(results)==len(rows)
        save(path,dict(info=meta,results=results,data=signature,outputs=fingerprint(results)))
        print('done',args.task,name,len(rows),flush=True)


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for k in ('work','parent','root','sayit'):
        cli.add_argument(k,type=Path)
    cli.add_argument('task',choices=('lock','4B','1.8','1.9','report'))
    cli.add_argument('panels',nargs='+')
    cli.add_argument('--model',type=Path)
    cli.add_argument('--version')
    cli.add_argument('--output',type=Path)
    args=cli.parse_args()
    if args.task=='lock':
        paired_manifest(args)
    elif args.task=='report':
        from compare_written19 import report
        report(args)
    else:
        run(args)
