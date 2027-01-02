"""Matched Qwen drafts. Run a clean installation of 1.8 or the pinned local 4B worker."""
from pathlib import Path
import argparse,sys,time
from bench17 import collect_control,fingerprint,digest
from field19 import load,save,raw,data
from record19 import load_run
from corpus18 import exclusive


def load18(parent):
    sys.path[:0]=[str(parent),str(parent/'model')]
    # Some corpus imports share the old audio accessor. Use the published copy only.
    sys.modules.pop('audio18',None)
    import audio18,delivery18
    assert Path(delivery18.__file__).resolve().parent==parent
    assert Path(audio18.__file__).resolve().parent==parent
    editor=delivery18.Editor(parent/'model',backend='cuda',threads=4)
    editor.warm()
    editor.semantic.load()
    assert editor.semantic.provider.device=='cuda'
    return editor,audio18,delivery18


def say(args,strings):
    results=[]
    info=load(args.parent/'corpus18.json')['sayit']
    with exclusive(args.work):
        for i in range(0,len(strings),384):
            group={str(j):x for j,x in enumerate(strings[i:i+384],i)}
            if any(x.strip() for x in group.values()):
                outputs,meta=collect_control(args,group)
                meta.pop('loadMs',None)
                assert meta==info
            else:
                outputs={}
            for k,x in group.items():
                out=outputs[k] if x.strip() else dict(text='',ms=0)
                results.append(dict(text=out['text'],ms=out['ms']))
            print('4B',len(results),flush=True)
    return results,info


def prior(work,name,older,strings,packet):
    editor,audio,ship=older
    results=[]
    for i,(x,item,p) in enumerate(zip(strings,data(work,name),packet,strict=True)):
        start=time.perf_counter()
        pcm=raw(work,item)
        y,trace=audio.reconcile(editor,x,pcm,dict(id=audio.signature(pcm),heard=p['heard']))
        assert not any(v for k,v in trace.items() if 'fallback' in k.lower())
        results.append(dict(text=y,ms=round((time.perf_counter()-start)*1000,2),
                       review=trace.get('review',0),accepted=trace.get('accepted',0)))
        if len(results)%100==0:
            print('1.8',name,len(results),flush=True)
    return results,dict(editor=editor.edition,checkpoint=editor.config['checkpoint'],gpu=editor.semantic.provider.name,
                        delivery=digest(Path(ship.__file__)),audio=digest(Path(audio.__file__)))


def process(args):
    work=args.work
    parent=load(args.parent/'corpus18.json')
    old=load18(args.parent) if args.version=='1.8' else None
    for name in args.panels:
        packet=load_run(work,name,'whole')
        strings=[z['heard'][0] for z in packet['rows']]
        if name=='archive':
            assert fingerprint(strings)==parent['inputs']
        key=dict(audio=packet['source'],observations=fingerprint([z['heard'] for z in packet['rows']]),
                 inputs=fingerprint(strings),script=digest(Path(__file__)),version=args.version)
        path=work/'baseline'/(name+'-'+args.version+'.json')
        if path.exists():
            obj=load(path)
            assert obj['key']==key
            assert obj['outputs']==fingerprint([z['text'] for z in obj['results']])
            print('reuse',name,args.version,len(strings),flush=True)
            continue
        print('start',name,args.version,len(strings),flush=True)
        if old:
            results,meta=prior(work,name,old,strings,packet['rows'])
        else:
            results,meta=say(args,strings)
        outputs=fingerprint([z['text'] for z in results])
        if name=='archive' and not old:
            assert outputs==parent['control'],(outputs,parent['control'])
        assert len(results)==len(strings)
        save(path,dict(key=key,outputs=outputs,model=meta,results=results))
        print('done',name,args.version,len(strings),outputs,flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit'):
        p.add_argument(key,type=Path)
    p.add_argument('version',choices=('4B','1.8'))
    p.add_argument('panels',nargs='+')
    process(p.parse_args())
