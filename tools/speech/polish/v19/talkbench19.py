"""Matched long-recording controls using one shared partition, with chronological context."""
import sys,time,argparse,hashlib
from pathlib import Path


def collect(args):
    from field19 import raw,data,load,save,fingerprint,digest
    from record19 import views,WEIGHTS,LIBRARY
    from native19 import Recognizer
    from audio18 import ranges,activity,signature
    with Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as rec:
        for key in args.panels:
            dest=args.work/'observations'/(key+'-long.json')
            summary=load(args.work/key/'summary.json')
            rows=data(args.work,key)
            assert fingerprint(rows)==summary['manifest']
            meta=dict(source=summary['manifest'],model=WEIGHTS,engine=LIBRARY,backend=rec.backend,
                      native=digest(Path(__file__).with_name('native19.py')))
            prev=[]
            if dest.exists():
                saved=load(dest)
                assert saved['meta']==meta and saved['hash']==fingerprint(saved['records'])
                prev=saved['records']
            for row in rows[len(prev):]:
                pcm=raw(args.work,row)
                bits=[]
                for a,b in ranges(pcm):
                    wave=pcm[a:b]
                    if activity(wave)<8:
                        continue
                    result=[rec.transcribe(v) for v in views(wave)]
                    heard=[v[0] for v in result]
                    bits.append(dict(start=a,end=b,id=signature(wave),heard=heard,
                                     retries=sum(int(bool(z[1]['status'])) for z in result)))
                assert any(z['heard'][0] for z in bits)
                prev.append(dict(sha=row['sha256'],segments=bits))
                save(dest,dict(meta=meta,records=prev,hash=fingerprint(prev)))
                print('Qwen',key,len(prev),len(bits),flush=True)


def read(args,key):
    from field19 import raw,data,load,save,fingerprint,digest
    from record19 import WEIGHTS,LIBRARY
    from audio18 import ranges,activity,signature
    folder=args.work/key
    obj=load(args.work/'observations'/(key+'-long.json'))
    assert obj['hash']==fingerprint(obj['records'])
    rows=data(args.work,key)
    assert obj['meta']['source']==load(folder/'summary.json')['manifest']==fingerprint(rows)
    assert obj['meta']['model']==WEIGHTS and obj['meta']['engine']==LIBRARY
    assert obj['meta']['native']==digest(Path(__file__).with_name('native19.py'))
    clips=[]
    for row,entry in zip(rows,obj['records'],strict=True):
        pcm=raw(args.work,row)
        assert entry['sha']==row['sha256']
        segments=[]
        for (a,b),part in zip([(a,b) for a,b in ranges(pcm) if activity(pcm[a:b])>=8],entry['segments'],strict=True):
            wave=pcm[a:b]
            assert (a,b,signature(wave))==(part['start'],part['end'],part['id'])
            if part['heard'][0]:
                segments.append((wave,part))
        clips.append(segments)
    return obj,clips


def inputs(clips):
    return ['\n'.join(p['heard'][0] for _,p in parts) for parts in clips]


def evaluate(args):
    from bench19 import start,runtime,Features,Review
    if args.task=='1.9':
        e,audio=start(args.model)
    from field19 import load,save,fingerprint,digest
    from baseline19 import say,load18
    if args.task=='1.8':
        e,audio,_=load18(args.parent)
    if args.task=='1.9':
        net=audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit)
        speak=Review(args.work,net,args.model)
        listen=Features(args.work,args.model,e,net.models)
    try:
        for name in args.panels:
            doc,clips=read(args,name)
            strings=inputs(clips)
            folder=args.work/'talk'/((args.version or 'main') if args.task=='1.9' else 'prior')
            dest=folder/(name+'-'+args.task+'.json')
            requirements=dict(source=doc['hash'],inputs=fingerprint(strings),name=name,version=args.task)
            if args.task=='4B':
                outs,meta=say(args,strings)
                outputs=[dict(text=o['text']) for o in outs]
            else:
                root=args.model if args.task=='1.9' else args.parent
                meta=dict(model=e.config['checkpoint'],files=runtime(root),gpu=e.semantic.provider.name)
                outputs=[]
                for i,parts in enumerate(clips):
                    lines=[]
                    traces=[]
                    context=[]
                    for wave,part in parts:
                        x=part['heard'][0]
                        prior='\n'.join(context)[-160 if args.task=='1.8' else -384:]
                        if args.task=='1.8':
                            y,st=audio.reconcile(e,x,wave,part,context=prior)
                        else:
                            y,st=audio.request(e,x,wave,speak,initial=x,packet=part,context=prior,listener=listen)
                        assert not any(v for k,v in st.items() if 'fallback' in k.lower() or k in ('staleAudio','incompleteCheck'))
                        lines.append(y)
                        context.append(x)
                        traces.append(st)
                    outputs.append(dict(text='\n'.join(lines),audit=traces))
                assert runtime(root)==meta['files']
            assert len(outputs)==len(strings)
            save(dest,dict(**requirements,meta=meta,results=outputs,outputs=fingerprint(outputs)))
            print(name,args.task,len(outputs),flush=True)
    finally:
        if args.task=='1.9':
            net.close()


def score(args):
    from field19 import load,save,data,fingerprint,digest
    from score19 import matrix,tabulate
    from collections import Counter
    report={}
    for key in args.panels:
        source,clips=read(args,key)
        inputs0=inputs(clips)
        summary=load(args.work/key/'summary.json')
        proof={'observation':source['hash'],'inputs':fingerprint(inputs0)}
        outputs={}
        for label in ('1.8','4B','1.9'):
            folder=args.work/'talk'/(args.version if label=='1.9' else 'prior')
            obj=load(folder/(key+'-'+label+'.json'))
            assert obj['inputs']==proof['inputs'] and obj['source']==source['hash'] and obj['name']==key
            assert obj['version']==label and obj['outputs']==fingerprint(obj['results']) and len(obj['results'])==len(clips)
            outputs[label]=obj['results']
            proof[label]=dict(outputs=obj['outputs'],meta=obj['meta'])
        pairs=[]
        counts=Counter()
        for i,(source_row,raw) in enumerate(zip(data(args.work,key),inputs0,strict=True)):
            predictions={'Qwen':raw,**{('auto' if k=='1.9' else k):o[i]['text'] for k,o in outputs.items()}}
            audit={}
            for st in outputs['1.9'][i]['audit']:
                if st.get('reviewMs'):
                    audit['timeMarked']=1
                for k,v in st.items():
                    if type(v) in (int,bool):
                        audit[k]=max(int(v),audit.get(k,0))
                        counts[k]+=int(v)
            pairs.append(dict(input=raw,expected=source_row['expected'],output=predictions,audit=audit))
        vec,flags=matrix(pairs)
        result=tabulate(key,vec,flags,True)
        report[key]=dict(**result,record=proof,summary=summary,segments=sum(map(len,clips)),
                         segmentAudit=dict(counts),script=digest(Path(__file__)))
    save(args.output,report)


if __name__=='__main__':
    assert __debug__
    parser=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit'):
        parser.add_argument(key,type=Path)
    parser.add_argument('task',choices=['collect','4B','1.8','1.9','score'])
    parser.add_argument('panels',nargs='+',choices=['talkdev','talk19','flowdev','flow19'])
    parser.add_argument('--model',type=Path)
    parser.add_argument('--version')
    parser.add_argument('--output',type=Path)
    args=parser.parse_args()
    if args.task=='collect':
        collect(args)
    elif args.task=='score':
        score(args)
    else:
        evaluate(args)
