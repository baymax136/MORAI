"""Compare actual chunked Qwen drafts on the user's short-turn repair API."""
from contextlib import ExitStack
from pathlib import Path
import argparse
from field19 import digest,fingerprint,load,save,data


def file(args,name,label):
    return args.work/'blocks'/((name+'-'+(args.version if label=='auto' else label))+'.json')


def proof(work,name):
    import chunks19 as chunks
    book=chunks.freeze(work,name)
    doc=chunks.load_drafts(work,name)
    return dict(set=book['selection'],texts=doc['outputs'],config=book['implementation'],
                model=book['model'],engine=book['engine'],n=book['total'])


def checked(path,src):
    obj=load(path)
    assert obj['inputs']==src and obj['outputs']==fingerprint(obj['rows'])
    return obj


def run(args):
    from bench19 import start,Features,Review,runtime
    with ExitStack() as ctx:
        if args.task=='auto':
            editor,audio=start(args.model)
            recognizer=ctx.enter_context(audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit))
            observer=Review(args.work,recognizer,args.model)
            senses=Features(args.work,args.model,editor,args.sayit)
            meta=dict(model=editor.config['checkpoint'],files=runtime(args.model),backend=recognizer.backend)
        elif args.task=='1.8':
            from baseline19 import load18
            editor,audio,pack=load18(args.parent)
            meta=dict(model=editor.config['checkpoint'],files=digest(Path(audio.__file__)),
                      delivery=digest(Path(pack.__file__)))
        else:
            assert args.task=='4B'
            from baseline19 import say
        import chunks19 as chunks
        for split in args.splits:
            src=proof(args.work,split)
            rows=[]
            path=file(args,split,args.task)
            if path.exists():
                cached=checked(path,src)
                if args.task!='4B':
                    assert cached['meta']==meta
                rows=cached['rows']
                if len(rows)==src['n']:
                    continue
            if args.task=='4B':
                results,meta=say(args,[v['draft'] for v in chunks.load_drafts(args.work,split)['rows']])
                rows=[dict(text=v['text']) for v in results]
                save(path,dict(inputs=src,outputs=fingerprint(rows),rows=rows,meta=meta))
            else:
                for j,item in enumerate(chunks.records(args.work,split)):
                    if j<len(rows):
                        continue
                    x,pcm,packet=item['draft'],item['pcm'],item['packet']
                    if args.task=='1.8':
                        y,s=audio.reconcile(editor,x,pcm,packet)
                        row=dict(text=y)
                    else:
                        # No timing, reference, boundary or split information.
                        y,s=audio.repair(editor,x,pcm,observer,listener=senses,packet=packet)
                        row=dict(text=y,audit=s)
                    assert not any(v for k,v in s.items() if 'fallback' in k.lower() or k in ('staleAudio','incompleteCheck'))
                    rows.append(row)
                    if len(rows)%64==0 or len(rows)==src['n']:
                        save(path,dict(inputs=src,outputs=fingerprint(rows),rows=rows,meta=meta))
                        print(args.task,split,len(rows),flush=True)
            assert len(rows)==src['n']
        if args.task=='auto':
            assert runtime(args.model)==meta['files']


def paired(args,name):
    import chunks19 as chunks
    from score19 import BASE
    inputs=proof(args.work,name)
    ref=chunks.freeze(args.work,name)['rows']
    systems={k:checked(file(args,name,k),inputs) for k in ('1.8','4B','auto')}
    meta={k:dict(v['meta'],outputs=v['outputs']) for k,v in systems.items()}
    labels={k:data(args.work,k) for k in chunks.GROUPS[name]}
    pairs=[]
    assert all(len(v['rows'])==len(ref) for v in systems.values())
    for j,(row,sample) in enumerate(zip(ref,chunks.records(args.work,name),strict=True)):
        panel,n=row['panel'],row['id']
        y=labels[panel][n]['expected']
        x=sample['draft']
        t=systems['auto']['rows'][j]
        pred={k:v['rows'][j]['text'] for k,v in systems.items()}
        pairs.append(dict(panel=panel,id=n,input=x,expected=y,audit=t['audit'],
                          output={BASE:x,**pred,'whole':sample['packet']['heard'][0]}))
    desc=chunks.load_drafts(args.work,name)
    return pairs,dict(inputs=inputs,predictors=meta,labels=fingerprint([v['expected'] for v in pairs]),
                      calls=sum(len(z['sizes']) for z in desc['rows']),retries=sum(z['retry']for z in desc['rows']))


def report(args):
    from score19 import matrix,tabulate
    from field19 import letters
    from score17 import align,omissions,exact_span
    from collections import Counter
    out={}
    for name in args.splits:
        pairs,meta=paired(args,name)
        results=tabulate(name,*matrix(pairs),confidence=True)
        extra=Counter()
        # Those missing spans that are actually recovered by a fresh decode
        # of the intact recording. This diagnostic is never used for selection.
        for row in pairs:
            ref=letters(row['expected'])
            paths={k:align(ref,letters(v))[1] for k,v in row['output'].items()}
            for a,b in omissions(align(ref,letters(row['input']))[1]):
                if not all('一'<=v<='鿿' for v in ref[a:b]):
                    continue
                k='clear' if exact_span(paths['whole'],a,b) else 'difficult'
                extra[k]+=1
                for s,path in paths.items():
                    extra[k+'/'+s]+=int(exact_span(path,a,b))
        out[name]=dict(**results,proof=meta,byWhole=extra)
    save(args.output,dict(panels=out,script=digest(Path(__file__)),setting='Nonoverlapping 3200 ms blocks, last >= 1400 ms, all samples retained'))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for k in ('work','parent','root','sayit'):
        cli.add_argument(k,type=Path)
    cli.add_argument('task',choices=('1.8','4B','auto','score'))
    cli.add_argument('splits',nargs='+',choices=('blocks-dev','blocks-test'))
    cli.add_argument('--model',type=Path)
    cli.add_argument('--version')
    cli.add_argument('--output',type=Path)
    args=cli.parse_args()
    if args.task=='score':
        report(args)
    else:
        run(args)
