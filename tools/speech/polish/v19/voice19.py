"""Secondary test of the full spoken-correction chain. Synthetic, never pooled with real audio."""
import argparse,hashlib,wave,sys
from pathlib import Path
from collections import Counter
from field19 import digest,load,save,fingerprint,letters,data,h
from written19 import tests

PARTS={'voicedev':'blind19','voicetest':'confirm19'}
VOICES=['Microsoft Huihui Desktop','Microsoft Yaoyao','Microsoft Kangkang']


def scripts(args,name):
    panel=PARTS[name]
    obj=tests(args.parent,panel)
    assert fingerprint(obj)==load(args.work/'written'/(panel+'.lock.json'))['content']
    return [r for r in obj if r['group'] in ('revision','preserve')]


def plan(args):
    units=[]
    for name in PARTS:
        for i,r in enumerate(scripts(args,name)):
            units.append(dict(id=name+'-%04d'%i,prompt=r['input'],voice=VOICES[i%3],rate=(0,2,4)[(i//3)%3]))
    return units


def prepare(args):
    folder=args.work/'synthesis'
    jobs=plan(args)
    path=folder/'schedule.json'
    if args.task=='plan':
        save(path,jobs)
        print(len(jobs),fingerprint(jobs))
        return
    assert load(path)==jobs
    all_pcm=set()
    for name in PARTS:
        records=[]
        for i,entry in enumerate(q for q in jobs if q['id'].startswith(name)):
            file=folder/(entry['id']+'.wav')
            with wave.open(str(file),'rb') as reader:
                assert reader.getparams()[:3]==(1,2,16000)
                pcm=reader.readframes(reader.getnframes())
            assert 12000<len(pcm)<22*32000,(name,i,len(pcm))
            code=hashlib.sha256(pcm).hexdigest()
            assert code not in all_pcm
            all_pcm.add(code)
            relative=name+'/'+entry['id']+'.pcm'
            target=args.work/relative
            target.parent.mkdir(exist_ok=True)
            if target.exists():
                assert digest(target)==code
            else:
                target.write_bytes(pcm)
            records.append(dict(audio=relative,source='System.Speech',seconds=len(pcm)/32000.,
                                expected=entry['prompt'],code=entry['id'],sha256=code,
                                speaker=entry['voice'],rate=entry['rate']))
        save(args.work/name/'manifest.json',records)
        print(name,len(records),round(sum(z['seconds'] for z in records),2),fingerprint(records))


def path(args,panel,label):
    return args.work/'oral'/('prior' if label=='1.8' else args.version)/(panel+'.json')


def process(args):
    from bench19 import start,runtime
    from record19 import load_run
    if args.task=='1.8':
        from baseline19 import load18
        editor,_,release=load18(args.parent)
        revise=release.revise
        root=args.parent
    else:
        root=args.model
        editor,_=start(root)
        from polish19 import revise
    key=runtime(root)
    for name in args.panels:
        initial=load_run(args.work,name,'whole')
        sources=[z['heard'][0] for z in initial['rows']]
        if args.task=='1.8':
            doc=load(args.work/'baseline'/(name+'-1.8.json'))
            out=[r['text'] for r in doc['results']]
            assert doc['outputs']==fingerprint(out)
        else:
            doc=load(args.work/'experiments'/args.version/(name+'.json'))
            out=[r['auto'] for r in doc['results']]
            assert doc['outputs']==fingerprint(doc['results'])
        assert doc['key']['inputs']==fingerprint(sources)
        responses=[]
        for i,seq in enumerate(out):
            if args.task=='1.9':
                from audio19 import allow_revision
                proposed,meta=revise(editor,seq)
                assert not any(v for k,v in meta.items() if 'fallback' in k.lower())
                responses.append(proposed if allow_revision(doc['results'][i]['audit'],meta) else seq)
                continue
            parts=[]
            for line in seq.split('\n'):
                if not line:
                    parts.append(line)
                    continue
                proposed,meta=revise(editor,line)
                assert not any(v for k,v in meta.items() if 'fallback' in k.lower())
                parts.append(proposed)
            responses.append('\n'.join(parts))
        assert key==runtime(root)
        info=dict(audio=initial['source'],prompt=fingerprint(sources),source=fingerprint(out),script=digest(Path(__file__)),
                  checkpoint=editor.config['checkpoint'],model=key,outputs=fingerprint(responses),items=responses)
        save(path(args,name,args.task),info)
        print(args.task,name,len(responses),info['outputs'])


def score(args):
    from score19 import paired_data,matrix,aggregate
    from score17 import align
    from intent17 import checks
    from audio18 import CRITICAL
    results={}
    for name in args.panels:
        rows,proof=paired_data(args.work,args.version,name)
        documents={}
        for label,base in [('1.8','1.8'),('1.9','auto')]:
            doc=load(path(args,name,label))
            answers=doc.pop('items')
            assert fingerprint(answers)==doc['outputs']
            assert doc['audio']==proof['audio'] and doc['prompt']==proof['inputs']
            assert doc['source']==fingerprint([z['output'][base] for z in rows])
            for z,v in zip(rows,answers,strict=True):
                z['output'][label+'-preview']=v
            documents[label]=doc
        vec,audit=matrix(rows)
        tables={}
        prompts=scripts(args,name) if name in PARTS else None
        report={}
        examples=[]
        for i,z in enumerate(rows):
            p=prompts[i] if prompts else {}
            if p:
                assert p['input']==z['expected']
            group=p.get('group','natural')
            bucket=tables.setdefault(group,{})
            raw=z['input']
            for label,output in z['output'].items():
                if label in ('preview','text'):
                    continue
                q=bucket.setdefault(label,Counter())
                ref=letters(p.get('expected',z['expected']))
                x,y=letters(raw),letters(output)
                d=align(ref,y)[0]
                before=align(ref,x)[0]
                critical=lambda s:CRITICAL.findall(s)
                q.update(n=1,chars=len(ref),edits=d,exact=int(not d),
                    asrInitiallyExact=int(x==letters(z['expected'])),modified=int(x!=y),
                    cleanHarm=int(not before and d>0),better=int(d<before),worse=int(d>before),
                    criticalChange=int(critical(x)!=critical(y)))
                if group=='revision':
                    factual,resolved=checks(output,p['patterns'],p.get('obsolete'))
                    q.update(facts=int(factual),resolved=int(resolved),
                             attemptedWrong=int(y!=x and not resolved))
                if label.endswith('-preview'):
                    base=z['output']['auto' if label=='1.9-preview' else '1.8']
                    q['previewChanged']+=int(letters(base)!=y)
                    if group=='revision' and letters(base)!=y:
                        q['previewUnresolved']+=int(not resolved)
            if p:
                examples.append(dict(prompt=p,raw=raw,results=z['output']))
        for group,scores in tables.items():
            for label,count in scores.items():
                print(name,group,label,*[count[k] for k in ('n','exact','resolved','attemptedWrong','cleanHarm',
                      'previewChanged','previewUnresolved','worse')])
        results[name]=dict(synthetic=bool(prompts),proof=proof,revisions=documents,faithful=aggregate(vec),
                           audit=audit,groups=tables,authoredExamples=examples)
    save(args.output,dict(panels=results,scoring=digest(Path(__file__))))

if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    p.add_argument('task',choices=['plan','prepare','1.8','1.9','score'])
    p.add_argument('panels',nargs='*')
    p.add_argument('--version')
    p.add_argument('--model',type=Path)
    p.add_argument('--output',type=Path)
    a=p.parse_args()
    if a.task in ('plan','prepare'):
        prepare(a)
    elif a.task=='score':
        score(a)
    else:
        process(a)

