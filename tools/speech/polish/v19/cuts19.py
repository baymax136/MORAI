"""Independent interrupted-stream tests. The damaged draft is decoded without the intact view."""
from pathlib import Path
import argparse,hashlib,re,sys
from types import SimpleNamespace
import numpy as np
from bench19 import NEW


def selection(work,name):
    """Seeded selection before reading transcripts and predictions. Balanced internal / tail."""
    from field19 import data,raw,h
    from dropout18 import stress
    quota=50 if name=='overlap19' else 100
    chosen=[]
    rows=data(work,name)
    for j in sorted(range(len(rows)),key=lambda j:h('P19:cut:'+rows[j]['sha256'])):
        pcm=raw(work,rows[j])
        if not 32000*2<=len(pcm)<=32000*18:
            continue
        try:
            broken,info=stress(pcm,len(chosen)%24)
        except ValueError:
            continue
        if len(broken)<7680 or broken==pcm:
            continue
        yield j,rows[j],broken,info
        chosen.append(j)
        if len(chosen)>=quota:
            break
    assert len(chosen)==quota,(name,len(chosen))


def prepare(args):
    from field19 import load,save,digest,fingerprint
    from native19 import Recognizer
    from record19 import WEIGHTS,LIBRARY
    from dropout18 import stress
    key=dict(model=WEIGHTS,library=LIBRARY,stress=digest(Path(stress.__code__.co_filename)),
             asr=digest(Path(__file__).with_name('native19.py')))
    with Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as net:
        assert 'Vulkan' in net.backend
        for name in NEW:
            path=args.work/'cuts'/(name+'.json')
            entries=list(selection(args.work,name))
            spec=dict(**key,device=net.backend,audio=fingerprint([r['sha256'] for j,r,x,q in entries]))
            rows=[]
            if path.exists():
                obj=load(path)
                rows=obj['rows']
                assert obj['key']==spec and fingerprint(rows)==obj['outputs']
            for j,r,broken,info in entries[len(rows):]:
                text,stats=net.transcribe(broken)
                rows.append(dict(**info,source=r['sha256'],index=j,changed=hashlib.sha256(broken).hexdigest(),
                                 text=text,retry=stats))
                if len(rows)%20==0 or len(rows)==len(entries):
                    save(path,dict(key=spec,outputs=fingerprint(rows),rows=rows))
                    print(name,len(rows),flush=True)


def artificial(work):
    from field19 import load,data,raw,fingerprint
    from record19 import load_run
    from audio18 import signature
    for name in NEW:
        doc=load(work/'cuts'/(name+'.json'))
        assert doc['outputs']==fingerprint(doc['rows'])
        whole=load_run(work,name,'whole')['rows']
        for (j,row,wave,info),cut in zip(selection(work,name),doc['rows'],strict=True):
            assert row['sha256']==cut['source'] and j==cut['index']
            assert hashlib.sha256(wave).hexdigest()==cut['changed'] and all(cut[k]==v for k,v in info.items())
            pcm=raw(work,row)
            yield dict(panel=name,id=j,pcm=pcm,input=cut['text'],expected=row['expected'],**info,
                       packet=dict(id=signature(pcm),heard=whole[j]['heard']))


def missing(work):
    """A separate, known missing phrase inside a correct Chinese draft, without audio corruption."""
    from field19 import data,raw,h,letters
    from record19 import load_run
    from audio18 import signature
    for name in NEW:
        rows=data(work,name)
        whole=load_run(work,name,'whole')['rows']
        count=0
        for j in sorted(range(len(rows)),key=lambda j:h('P19:text:'+rows[j]['sha256'])):
            x=whole[j]['heard'][0]
            if letters(x)!=letters(rows[j]['expected']):
                continue
            k=count%7+2
            spans=[m.start() for m in re.finditer('(?=[一-鿿]{'+str(k+2)+'})',x)]
            if not spans or len(letters(x))<k+6:
                continue
            idx=spans[int(rows[j]['sha256'][:8],16)%len(spans)]+1
            short=x[:idx]+x[idx+k:]
            a=len(letters(x[:idx]))
            pcm=raw(work,rows[j])
            yield dict(panel=name,id=j,pcm=pcm,input=short,expected=rows[j]['expected'],condition='internal',
                       interval=[a,a+k],group='gap-text',gap=k,packet=dict(id=signature(pcm),heard=whole[j]['heard']))
            count+=1
            if count==70:
                break


def historic(args,split):
    from field19 import load
    import dropout18
    src,record=dropout18.records(SimpleNamespace(work=args.work,old=args.parent.parent/'morai-polish-17',
                                    split=split,cache=args.work/'audio18'))
    assert record['identity']==load(args.parent/'audio18.json')['inputs'][split]['evidence']
    for j,((name,r,pcm),event) in enumerate(zip(src,record['events'],strict=True)):
        d=event['truncated']
        yield dict(panel=name,id=j,pcm=pcm,input=d['text'],expected=r['expected'],packet=event['packet'],
                   condition=d['condition'],gap=d['gap'])


def panel(args,split):
    if split=='cuts':
        return list(artificial(args.work))
    if split=='absent':
        return list(missing(args.work))
    assert split in ('legacy','fresh')
    return list(historic(args,split))


def identity(rows):
    from field19 import fingerprint
    return fingerprint([{k:v for k,v in r.items() if k!='pcm'} for r in rows])


def baseline(args):
    from field19 import load,save,fingerprint,digest
    from baseline19 import load18,say
    mode=args.task
    if mode=='1.8':
        editor,audio,ship=load18(args.parent)
    for split in args.splits:
        rows=panel(args,split)
        folder=args.work/'cuts'
        dest=folder/(split+'-'+mode+'.json')
        key=identity(rows)
        if dest.exists():
            obj=load(dest)
            assert obj['source']==key and obj['outputs']==fingerprint(obj['rows'])
            continue
        if mode=='4B':
            if split in ('legacy','fresh'):
                original=load(args.work/'audio18'/(split+'-4B.json'))
                assert original['identity']==load(args.parent/'audio18.json')['inputs'][split]['evidence']
                results=[dict(text=z['4B']['text']) for z in original['rows']]
                meta=original['worker']
            else:
                answer,meta=say(args,[r['input'] for r in rows])
                results=[dict(text=z['text']) for z in answer]
        else:
            meta=dict(version=editor.edition,checkpoint=editor.config['checkpoint'],gpu=editor.semantic.provider.name,
                      delivery=digest(Path(ship.__file__)),policy=digest(Path(audio.__file__)))
            results=[]
            for r in rows:
                def apply(loss):
                    out,trace=audio.reconcile(editor,r['input'],r['pcm'],r['packet'],loss=loss)
                    assert not any(v for k,v in trace.items() if 'fallback' in k.lower() or k=='staleAudio')
                    return out
                results.append(dict(text=apply(None),marked=apply(r['condition'])))
                if len(results)%100==0:
                    print(split,len(results),flush=True)
        assert len(results)==len(rows)
        save(dest,dict(source=key,outputs=fingerprint(results),rows=results,meta=meta))
        print(split,mode,len(rows),flush=True)


def evaluate(args):
    from bench19 import start,Review,Features,runtime
    editor,audio=start(args.model)
    from field19 import save,load,digest,fingerprint
    key=dict(model=editor.config['checkpoint'],files=runtime(args.model),script=digest(Path(__file__)))
    with audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as net:
        speak=Review(args.work,net,args.model)
        listen=Features(args.work,args.model,editor,net.models)
        for split in args.splits:
            rows=panel(args,split)
            spec=dict(key,source=identity(rows))
            dest=args.work/'cuts'/args.version/(split+'.json')
            results=[]
            if dest.exists():
                obj=load(dest)
                assert obj['key']==spec and obj['outputs']==fingerprint(obj['rows'])
                results=obj['rows']
            for r in rows[len(results):]:
                pcm=r['pcm']
                track=listen(pcm)
                x=r['input']
                draft=editor.analyze(x)
                # Do not pass the uncorrupted transcript, damaged interval or reference to the detector.
                # Same packet, matching test and accepted-patch policy as the local client.
                def apply(flag):
                    return audio.repair(editor,x,pcm,speak,draft=draft,packet=r['packet'],listener=lambda _:track,loss=flag)
                y,info=apply(None)
                z,note=apply(r['condition'])
                assert not any(v for tr in (draft[1],info,note) for k,v in tr.items() if 'fallback' in k.lower() or k=='staleAudio')
                results.append(dict(text=y,marked=z,plain=draft[0],audit=info,flag=note))
                if len(results)%50==0 or len(results)==len(rows):
                    save(dest,dict(key=spec,outputs=fingerprint(results),rows=results))
                    print(split,len(results),speak.calls,speak.hits,flush=True)
    assert runtime(args.model)==key['files']


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for k in ('work','parent','root','sayit'):
        cli.add_argument(k,type=Path)
    cli.add_argument('task',choices=('prepare','1.8','4B','evaluate','score'))
    cli.add_argument('splits',nargs='*')
    cli.add_argument('--model',type=Path)
    cli.add_argument('--version')
    cli.add_argument('--output',type=Path)
    args=cli.parse_args()
    if args.task=='prepare':
        prepare(args)
    elif args.task=='evaluate':
        evaluate(args)
    elif args.task=='score':
        from compare_cuts19 import main
        main(args)
    else:
        baseline(args)
