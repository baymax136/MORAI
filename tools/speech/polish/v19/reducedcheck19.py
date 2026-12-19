"""Matched development ablation of alternative same-size acoustic spotters.

Use ordinary native first drafts throughout. The waveform and the observer
are identical in both arms. Only the unmodified, singleton encoder pass can
start a candidate. Recheck every member of the union in the deployed
editor, including those that the other spotter would never choose.
"""
import argparse,time
from pathlib import Path
from collections import Counter
from field19 import data,raw,letters,digest,fingerprint,load,save
from bench19 import runtime,Review,start
from voiceablate19 import PANELS


def method(args):
    files=runtime(args.root)
    tags=[]
    for tag in args.tags:
        if tag not in ('softC','softE','softF','softG'):
            raise ValueError(tag)
        rec=load(args.work/tag/'train.json')
        assert rec['complete'] and rec['weights']==digest(args.work/tag/'voicing.safetensors')
        tags.append(dict(tag=tag,weights=rec['weights'],levels=rec['levels'],parameters=rec['parameters']))
    cfg=load(args.root/'model/generator.json')
    assert len({t['parameters']for t in tags})==len({tuple(t['levels'])for t in tags})==1
    return dict(model=cfg['checkpoint'],code=files,source=digest(Path(__file__)),variants=tags)


def networks(args):
    from voicing19 import network
    from safetensors.numpy import load_file
    result=[]
    for tag in args.tags:
        weights=load_file(str(args.work/tag/'voicing.safetensors'))
        blob=b''.join(weights[k].tobytes()for k in sorted(weights))
        if tag=='softC':
            assert blob==(args.root/'model/voicing.bin').read_bytes()
        result.append(network(blob,'cuda'))
    return result


def collect(args,editor,audio,nets):
    import torch
    import weakword19
    from record19 import load_run
    from alignment19 import Track
    t=time.monotonic()
    cases=[]
    refs={}
    base=audio.Listener(editor,args.models)
    assert base.voicing.shared
    with torch.inference_mode():
        for key in PANELS:
            source=data(args.work,key)
            texts=load_run(args.work,key,'whole')['rows']
            refs[key]=dict(n=len(texts),audio=fingerprint([z['sha256']for z in source]),
                           draft=fingerprint([z['heard'][0]for z in texts]))
            for i,(row,item)in enumerate(zip(source,texts,strict=True)):
                rawtext=item['heard'][0]
                x=base.extract(raw(args.work,row))
                track=Track(base.alphabet,base.net(x[None]).log_softmax(-1)[0].cpu().numpy())
                track.simultaneous=base.speakers(x[None]).sigmoid()[0].cpu().numpy()
                points=[]
                for net in nets:
                    p=weakword19.locate(track,rawtext,net(x[None])[0].cpu().numpy())
                    points.append(None if not p else [p.index,p.word])
                if any(points):
                    cases.append([key,i,points])
            print(key,len(cases),round(time.monotonic()-t,1),flush=True)
    return dict(cases=cases,inputs=refs,protocol=method(args))


def execute(args,editor,audio,nets,panel):
    import weakword19
    from record19 import load_run
    from score17 import align,omissions
    loaded={}
    rows=[]
    with audio.Recognizer(args.models/'runtime-2.2.1',args.models)as decoder:
        rec=Review(args.work,decoder,args.root)
        for case,(key,i,spots)in enumerate(panel['cases']):
            assert key in PANELS
            if key not in loaded:
                loaded[key]=data(args.work,key),load_run(args.work,key,'whole')['rows']
            cases,readings=loaded[key]
            heard=readings[i]['heard']
            pcm=raw(args.work,cases[i])
            reference=letters(cases[i]['expected'])
            text=heard[0]
            a,idx,_=align(reference,letters(text))
            gaps=[reference[l:h]for l,h in omissions(idx)]
            packet=dict(id=audio.signature(pcm),heard=heard)
            if not editor._listener:
                editor.acoustic(args.models,pcm)
            listener=editor._listener
            draft=editor.analyze(text)
            results=[]
            for net,pt in zip(nets,spots,strict=True):
                listener.voicing.net=net
                obs=editor.acoustic(args.models,pcm)
                p=weakword19.locate(obs,text,obs.voicing)
                assert pt==([p.index,p.word]if p else None)
                y,stats=audio.request(editor,text,pcm,rec,initial=text,packet=packet,draft=draft)
                assert not stats.get('incompleteCheck') and not any(v for k,v in stats.items()if 'fallback' in k.lower())
                d=align(reference,letters(y))[0]
                results.append(dict(profile=bool(p),literal=bool(p and p.word in gaps),
                    changed=letters(y)!=letters(text),manual=bool(stats.get('manual')),score=a-d,
                    weak=bool(stats.get('weakWord')),marker=bool(stats.get('reviewMs')),
                    output=fingerprint([text,y])))
            rows.append(dict(name=key,i=i,source=a,observations=results))
            if case%15==0:
                print('check',case,flush=True)
    return rows


def summarize(rows,tags):
    scores={}
    for j,tag in enumerate(tags):
        stat=Counter()
        for z in rows:
            m=z['observations'][j]
            stat.update({k:int(v)for k,v in m.items()if k!='output'})
            stat.update(better=int(m['score']>0),worse=int(m['score']<0),
                        damaged=int(z['source']==0 and m['score']<0))
        scores[tag]=dict(stat)
    return scores


def run(args):
    import torch
    torch.set_num_threads(2)
    torch.cuda.set_per_process_memory_fraction(.47)
    editor,audio=start(args.root)
    nets=networks(args)
    parent=args.output.with_suffix('.union.json')
    if parent.exists():
        panel=load(parent)
        assert panel['protocol']==method(args)
        from record19 import load_run
        assert list(panel['inputs'])==PANELS
        for key,check in panel['inputs'].items():
            current=data(args.work,key)
            docs=load_run(args.work,key,'whole')['rows']
            assert fingerprint([z['sha256']for z in current])==check['audio']
            assert fingerprint([z['heard'][0]for z in docs])==check['draft']
    else:
        panel=collect(args,editor,audio,nets)
        save(parent,panel)
    rows=execute(args,editor,audio,nets,panel)
    result=dict(protocol=method(args),source=digest(parent),rows=rows,scores=summarize(rows,args.tags))
    if args.output.exists():
        assert load(args.output)==result
    else:
        save(args.output,result)
    print(result['scores'],flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for key in ('work','root','models','output'):
        p.add_argument(key,type=Path)
    p.add_argument('tags',nargs='+')
    run(p.parse_args())

