"""Replay mixed speech through the opt-in deep mode and audit separate excerpts.

Measure the time marker, the actual displayed quote, and what one local
recognition of each anonymous voice could in principle recover. Never
attribute this last diagnostic to the delivered text or to displayed quotes.
"""
from collections import Counter
from pathlib import Path
from difflib import SequenceMatcher
import argparse,time
import numpy as np
from bench19 import start,runtime,Features,Review


def focus(signal):
    from listen19 import waveform
    v=np.frombuffer(signal,'<i2').astype('f')
    high=max(1.,float(np.percentile(abs(v),99.95)))
    level=np.clip(np.rint(v*(24300/high)),-32765,32765).astype('<i2')
    return waveform(level,1.,5120)


def replay(args):
    editor,audio=start(args.model)
    from listen19 import waveform
    from field19 import raw,load,data,save,digest,fingerprint
    from record19 import load_run
    work=args.work
    with audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as net:
        assert 'Vulkan' in net.backend
        reviewer=Review(work,net,args.model)
        listen=Features(work,args.model,editor,net.models)
        for name in args.panels:
            source=load_run(work,name,'whole')
            cases=data(work,name)
            path=work/'side'/args.version/(name+'.json')
            heard=[v['heard'] for v in source['rows']]
            assert source['backend']==net.backend
            spec=dict(model=editor.config['checkpoint'],code=runtime(args.model),backend=net.backend,
                      audio=source['source'],observations=fingerprint(heard),script=digest(Path(__file__)))
            rows=[]
            if path.is_file():
                doc=load(path)
                assert doc['spec']==spec and doc['hash']==fingerprint(doc['results'])
                rows=doc['results']
            t0=time.monotonic()
            for i in range(len(rows),len(cases)):
                pcm=raw(work,cases[i])
                x=heard[i][0]
                packet=dict(id=audio.signature(pcm),heard=heard[i])
                value,audit=audio.request(editor,x,pcm,reviewer,initial=x,packet=packet,full=True,listener=listen)
                assert not any(v for k,v in audit.items() if 'fallback' in k.lower() or k in ('staleAudio','incompleteCheck'))
                mark=audio.marker(1,0,audit) if audit.get('reviewMs') else {}
                local=[]
                if 'isolateMs' in mark:
                    lo,hi=mark['isolateMs']
                    section=pcm[lo*32:hi*32]
                    assert hi>lo and audit['manual'] and value==x
                    clips=[focus(section)]+[waveform(s,1.,5120) for s in editor.separate(section)]
                    local=[reviewer.decode(t) for t in clips]
                rows.append(dict(output=value,detail=audit,mark=mark,local=local))
                if len(rows)%20==0 or len(rows)==len(cases):
                    save(path,dict(spec=spec,results=rows,hash=fingerprint(rows)))
                    print(name,len(rows),round(time.monotonic()-t0,2),reviewer.calls,reviewer.hits,flush=True)
            assert len(rows)==len(cases) and spec['code']==runtime(args.model)


def summarize(work,version,name):
    from field19 import load,data,fingerprint,letters
    from record19 import load_run
    from localization19 import detection,words
    source=load_run(work,name,'whole')
    heard=[v['heard'] for v in source['rows']]
    doc=load(work/'side'/version/(name+'.json'))
    assert doc['spec']['audio']==source['source'] and doc['spec']['observations']==fingerprint(heard)
    observations=doc['results']
    assert doc['hash']==fingerprint(observations)
    metric=Counter()
    for item,views,z in zip(data(work,name),heard,observations,strict=True):
        x=views[0]
        m=z['mark']
        audit=z['detail']
        side=letters(m.get('excerpt',''))
        counts,turns=detection(item,x,audit)
        unseen=[u for u in turns if not u['seen']]
        a,b=m.get('isolateMs',[0,0])
        excerpt=bool(side)
        metric.update(counts)
        metric.update(isolation=int(b>a),quotes=int(excerpt),bodyChanged=int(letters(z['output'])!=letters(x)),
                       sideQuotes=int(excerpt and bool(audit.get('separatedViews'))),
                       monoQuotes=int(excerpt and not audit.get('separatedViews')),
                       locatedIsolation=int(b>a and any(u['lo']<=(a+b)/2<=u['hi'] for u in unseen)))
        if excerpt:
            assert audit['manual'] and not audit.get('accepted') and x==z['output']
            match=any(side in letters(v['text']) for v in item['turns'])
            new=any(side in v['target'] for v in unseen)
            pos=(m['startMs']+m['endMs'])/2
            center=any(side in v['target'] and v['lo']<=pos<=v['hi'] for v in unseen)
            metric.update(correctQuotes=match,unmatchedQuotes=not match,quotesInLostTurn=new,localizedQuotes=center,
                          completeQuotes=any(side==v['target'] for v in unseen))
        for u in unseen:
            value=letters(z['output'])
            t=u['target']
            metric.update(bodyComplete=t in value,bodyAny=bool(u['distinct']&words(value,3)))
            if not z['local']:
                continue
            assert len(z['local'])==3
            raw,*both=list(map(letters,z['local']))
            metric['withinMarkedFiles']+=1
            for label,candidates in [('direct',[raw]),('split',both),('union',[raw,*both])]:
                dist=max(SequenceMatcher(None,t,s,autojunk=False).find_longest_match().size for s in candidates)
                chars=u['distinct']&set().union(*(words(s,3) for s in candidates))
                for key,val in [('exact',dist==len(t)),('four',dist>=4),('six',dist>=6),
                                ('anyUnique',bool(chars)),('uniqueTrigrams',len(chars))]:
                    metric[label+'/'+key]+=int(val)
    for k in ('syncSpreadMs','uniform0','uniform200'):
        metric[k]=round(metric[k],3)
    print(name,dict(metric),flush=True)
    return dict(metrics=dict(metric),proof=dict(**doc['spec'],result=doc['hash']))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for key in ('work','model','sayit','output'):
        cli.add_argument(key,type=Path)
    cli.add_argument('version')
    cli.add_argument('panels',nargs='+',choices=['interdev','inter19'])
    args=cli.parse_args()
    replay(args)
    from field19 import save
    panels={k:summarize(args.work,args.version,k) for k in args.panels}
    save(args.output,dict(panels=panels,method='Full mode. Excerpt measured verbatim within one turn. '
         'Direct / split / union are offline opportunity diagnostics only, never counted as released edits.'))
