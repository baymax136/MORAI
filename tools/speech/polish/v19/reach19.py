"""Long-distance diagnostics. These authored anchors were developed on the prototype."""
import argparse
from collections import Counter
from pathlib import Path
from field19 import digest,load,save,letters,fingerprint
from bench19 import runtime


def cases(ordinal=False):
    if ordinal:
        from ordercheck19 import cases as orders
        return orders()
    cfg=load(Path(__file__).with_suffix('.json'))
    middle=cfg['background']
    rows=[]
    for i,(head,request,term,short) in enumerate(cfg['pairs']):
        assert term in head and request.count(short)==1 and term!=short
        x=request+'。'
        y=x.replace(short,term)
        for kind,prior,draft,target in (
            ('deletion' if len(term)>len(short) else 'substitution',head+middle,x,y),
            ('correct',head+middle,y,y),
            ('alias',head+'，简称'+short+middle,x,x),
            ('literal',head+middle+'前后都按原话记。',x,x),
            ('other',head+middle+'这是另一个项目。',x,x)):
            rows.append(dict(anchor=i,group=kind,context=prior,draft=draft,target=target))
    assert len({x['context']+x['draft'] for x in rows})==len(rows)
    return rows


def file(args,kind):
    folder='prior' if kind!='1.9' else args.version
    return args.work/('ordinals' if args.ordinal else 'distant')/folder/(kind+'.json')


def observe(args):
    from bench19 import start
    rows=cases(args.ordinal)
    strings=[r['context']+r['draft'] for r in rows]
    if args.task=='4B':
        from baseline19 import say
        items,meta=say(args,strings)
        result=[dict(full=z['text']) for z in items]
    else:
        folder=args.parent if args.task=='1.8' else args.model
        if args.task=='1.8':
            from baseline19 import load18
            e,_,_=load18(args.parent)
        else:
            e,_=start(folder)
        meta=dict(model=e.config['checkpoint'],files=runtime(folder),device=e.semantic.provider.name)
        result=[]
        for r,s in zip(rows,strings,strict=True):
            y,info=e.analyze(s)
            part,stats=e.analyze(r['draft'],context=r['context'])
            for record in info,stats:
                assert not any(v for k,v in record.items() if 'fallback' in k.lower())
            result.append(dict(full=y,turn=part))
            if len(result)%20==0:
                print(args.task,len(result),flush=True)
        assert runtime(folder)==meta['files']
    target=file(args,args.task)
    doc=dict(source=fingerprint(rows),inputs=fingerprint(strings),results=result,
             outputs=fingerprint(result),meta=meta,script=digest(Path(__file__)))
    if target.exists():
        previous=load(target)
        previous['script']=doc['script']
        assert previous==doc
    save(target,doc)


def score(args):
    rows=cases(args.ordinal)
    proof={}
    stats={}
    for name in ['1.8','4B','1.9']:
        obj=load(file(args,name))
        observed=obj.pop('results')
        proof[name]=obj
        assert obj['source']==fingerprint(rows) and obj['outputs']==fingerprint(observed)
        for mode in observed[0]:
            groups={}
            for r,output in zip(rows,observed,strict=True):
                left=r['context'] if mode=='full' else ''
                text=output[mode]
                x=left+r['draft']
                y=left+r['target']
                exact=letters(text)==letters(y)
                stable=int(text==x)
                key=r['group']
                def update(kind):
                    groups.setdefault(kind,Counter()).update(n=1,exact=int(exact),identical=stable,
                        strict=int(text==y),priorChanged=int(not text.startswith(left)),
                        wrongAuto=int(not exact and letters(text)!=letters(x)))
                if args.ordinal and key=='select':
                    from ordercheck19 import choice
                    groups.setdefault('modifier',Counter()).update({choice(r,text):1})
                update(key)
                update('missing' if r['draft']!=r['target'] else 'preserve')
            stats[name+'-'+mode]=groups
            print(name,mode,{k:dict(v) if k=='modifier' else (v['exact'],v['n'],v['wrongAuto']) for k,v in groups.items()})
    assert len({r['inputs'] for r in proof.values()})==1
    save(args.output,dict(authored=True,development=True,anchors=len({r['anchor'] for r in rows}),ordinal=args.ordinal,
                          distance=0 if args.ordinal else len(load(Path(__file__).with_suffix('.json'))['background']),
                          proof=proof,metrics=stats))


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for name in ('work','parent','root','sayit'):
        p.add_argument(name,type=Path)
    p.add_argument('task',choices=['1.8','1.9','4B','score'])
    p.add_argument('--ordinal',action='store_true')
    p.add_argument('--model',type=Path)
    p.add_argument('--version')
    p.add_argument('--output',type=Path)
    args=p.parse_args()
    if args.task=='score':
        score(args)
    else:
        observe(args)

