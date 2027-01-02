"""Score one freshly decoded Qwen3-ASR 1.7B draft per recording. PCM stays in WORK."""
from collections import Counter
from pathlib import Path
import json,sys,time,hashlib
from contextlib import ExitStack


def sha(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def fingerprint(data):
    return hashlib.sha256(json.dumps(data,ensure_ascii=False,sort_keys=True).encode()).hexdigest()


def read(p):
    return json.loads(p.read_text('utf8'))


def write(p,data):
    tmp=p.with_suffix('.pending')
    tmp.write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
    tmp.replace(p)


def identity(root,primary):
    cfg=read(root/'model/generator.json')
    assert all(sha(root/'model'/p)==v for p,v in cfg['files'].items())
    paths=list((root/'model').glob('*.py'))
    paths.extend(root/p for p in (('polish18.py',) if primary else ('refined17.py','release17.py','explicit_release.py','transfer17.py','dialogue17.py')))
    return dict(checkpoint=cfg['checkpoint'],scripts={str(p.relative_to(root)):sha(p) for p in paths})


def infer(work,mode,root,lib=None,models=None):
    primary=mode=='new'
    root=root.resolve()
    sys.path[:0]=[str(root),str(root/'model')]
    if primary:
        from polish18 import Editor
        import audio18
    else:
        from release17 import Editor
    data=read(work/'drafts18.json')
    assert len(data)==1100 and len({r['sha256'] for r in data})==1100
    model=identity(root,primary)
    cache=work/f'voice-{mode}.json'
    editor=Editor(root/'model',threads=4,backend='cuda')
    editor.warm()
    editor.semantic.load()
    editor.analyze('帮我看一下现在的运行状况。')
    assert editor.semantic.provider.device=='cuda'
    meta=dict(model=model,inputs=fingerprint([r['input'] for r in data]),
              audio=fingerprint([r['sha256'] for r in data]),device=editor.semantic.provider.name)
    rows=[]
    if cache.exists():
        earlier=read(cache)
        assert earlier['meta']==meta
        rows=earlier['rows']
    with ExitStack() as stack:
        rec=None
        for idx,r in enumerate(data):
            if idx<len(rows):
                continue
            file=work/r['panel']/(r['code']+'.pcm')
            assert sha(file)==r['sha256']
            x=r['input']
            start=time.perf_counter()
            y,trace=editor.analyze(x)
            ms=(time.perf_counter()-start)*1000
            out=y
            if primary:
                pcm=file.read_bytes()
                if audio18.needs_review(x,pcm) and len(pcm)<=24*32000:
                    if rec is None:
                        rec=stack.enter_context(audio18.Recognizer(lib,models))
                    out,proof=audio18.repair(editor,x,pcm,rec,_initial=x)
                    assert out==y or proof.get('accepted')
                    trace.update(proof)
            if any(v and k.lower().endswith('fallback') for k,v in trace.items()):
                raise RuntimeError(trace)
            rows.append(dict(result=out,text=y,ms=round(ms,2),trace={k:int(v) for k,v in trace.items()
                       if isinstance(v,(int,bool)) and v and k in ('review','accepted','added','multi','manual','contextCopy','contextSpelling','contextVeto','judgeVeto','keepCompound')}))
            if len(rows)%100==0 or len(rows)==len(data):
                write(cache,dict(meta=meta,rows=rows))
                print(mode,len(rows),sum(i['trace'].get('review',0) for i in rows),flush=True)


def report(work,base,out):
    from score17 import measure,paired
    from bench_text_score import impact
    records=read(work/'voice18.json')
    draft=read(work/'drafts18.json')
    corpus=read(out/'corpus18.json')
    assert all(dict(a,control=b['control'])==b for a,b in zip(draft,records,strict=True))
    runs={k:read(work/f'voice-{k}.json') for k in ('old','new')}
    for k,run in runs.items():
        assert run['meta']['inputs']==fingerprint([r['input'] for r in records])
        assert run['meta']['audio']==fingerprint([r['sha256'] for r in records])
        assert identity(base if k=='old' else out,k=='new')==run['meta']['model']
        assert len(run['rows'])==len(records)
    assert corpus['n']==len(records)
    groups={'all':records,'old':[r for r in records if not r['fresh']],
            'fresh':[r for r in records if r['fresh']],
            'mandarin':[r for r in records if not r['panel'].startswith('mixed')],
            'mixed':[r for r in records if r['panel'].startswith('mixed')]}
    groups.update({name:[r for r in records if r['panel']==name] for name in sorted({r['panel'] for r in records})})
    for i,r in enumerate(records):
        old,new=[runs[k]['rows'][i] for k in ('old','new')]
        r.update(group=r['panel'],ms={},trace=new['trace'],output={'asr':r['input'],'1.7':old['text'],
                 'text18':new['text'],'1.8':new['result'],'4B':r['control']})
    summary,comparisons,changes,reviews={},{},{},{}
    for name,group in groups.items():
        summary[name]={v:measure(group,v) for v in group[0]['output']}
        comparisons[name]={v:paired(group,'1.8',v) for v in ('asr','1.7','text18','4B')}
        changes[name]={v:impact(group,v) for v in ('1.7','1.8','4B')}
        reviews[name]=sum((Counter(r['trace']) for r in group),Counter())
        print(name,[(v,a['cer'],a['damage']) for v,a in summary[name].items()],reviews[name],flush=True)
    archive=read(base/'replay-text.json')['summary']['combined']['large']
    matches={v:all(summary['old'][v][k]==archive[label][k] for k in ('n','exact','damage','characters','edits','worse','better','spans','restored'))
             for v,label in (('asr','asr'),('4B','4B'),('1.7','text'))}
    write(out/'voice18.json',dict(summary=summary,paired=comparisons,reviews=reviews,impact=changes,previousMatches=matches,
          runs={k:v['meta'] for k,v in runs.items()},corpus=sha(out/'corpus18.json')))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Checks required')
    action=sys.argv[1]
    if action=='score':
        report(*map(Path,sys.argv[2:]))
    elif action in ('new','old'):
        infer(Path(sys.argv[2]),action,*map(Path,sys.argv[3:]))
    else:
        raise ValueError('Expected old, new, or score')

