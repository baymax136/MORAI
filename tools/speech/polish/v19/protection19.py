"""Metamorphic regression on known, unmodified native development turns.

The edit list is deliberately enriched in old successes. It measures
invariance to unrelated terms, a neutral preceding sentence, and a veto
when a protected spelling would change. It does not measure prevalence.
"""
from collections import Counter
from pathlib import Path
import argparse
from bench19 import start,runtime,Features,Review
from field19 import load,save,fingerprint,digest,data,raw,letters

DEV={'archive':[918], 'meeting19':[209,364,378,436,640],
     'hall19':[452,574,580,662], 'webcheck19':[1025,1027], 'head19':[844,192],
     'roomcheck19':[234,726],'brisk19':[826],'array19':[541]}
UNRELATED=('幽兰回声实验室','山丘气象台')
PRIOR='上一段讲的是安排。'


def verify(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.47)
    ed,api=start(a.root)
    from record19 import load_run
    from score17 import align
    counts=Counter()
    report=[]
    with api.Recognizer(a.models/'runtime-2.2.1',a.models)as net:
        rec=Review(a.work,net,a.root)
        listen=Features(a.work,a.root,ed,net.models)
        for panel,indices in DEV.items():
            rows=data(a.work,panel)
            reads=load_run(a.work,panel,'whole')['rows']
            for n in indices:
                row=rows[n]
                heard=reads[n]['heard']
                x=heard[0]
                pcm=raw(a.work,row)
                package=dict(id=api.signature(pcm),heard=heard)
                def infer(terms=(),context=''):
                    value,stats=api.request(ed,x,pcm,rec,initial=x,packet=package,
                                              terms=terms,context=context,listener=listen)
                    assert not any(v for k,v in stats.items()if 'fallback'in k.lower())
                    assert not stats.get('staleAudio') and not stats.get('incompleteCheck')
                    return value,stats
                y,info=infer()
                g=letters(row['expected'])
                def improvement(v):
                    return align(g,letters(x))[0]-align(g,letters(v))[0]
                assert not any(w in x+y for w in UNRELATED)
                alt,alt_info=infer(UNRELATED)
                prior,meta=infer((),PRIOR)
                protected,veto=infer((x,y)if x!=y else(x,))
                counts.update(n=1,edited=int(x!=y),manual=int(bool(info.get('manual'))),
                    unrelatedAgrees=int(alt==y),historyAgrees=int(prior==y),
                    unrelatedMarks=int(alt_info.get('reviewMs')==info.get('reviewMs')),
                    vetoAgrees=int(protected==x),vetoed=int(bool(veto.get('keepTerm'))),
                    disclosed=int(any(alt_info.get(k)for k in ('listenFor','excerpt','suggestion'))),
                    worse=int(min(map(improvement,(y,alt,prior,protected)))<0))
                report.append(dict(panel=panel,index=n,digest=row['sha256'],
                                   outputs=fingerprint([x,y,alt,prior,protected]),
                                   improvement=list(map(improvement,(y,alt,prior,protected))),
                                   protected=protected==x,same=alt==y,history=prior==y))
            print(panel,counts['n'],flush=True)
    result=dict(model=ed.config['checkpoint'],code=runtime(a.root),test=digest(Path(__file__)),
                scores=dict(counts),results=report)
    if a.output.exists():
        assert result==load(a.output)
    else:
        save(a.output,result)
    print(dict(counts),flush=True)
    if a.require:
        assert counts['historyAgrees']==counts['unrelatedAgrees']==counts['unrelatedMarks']==counts['vetoAgrees']==counts['n']
        assert counts['edited']==counts['vetoed'] and counts['worse']==counts['disclosed']==0


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    for key in ('work','root','models','output'):
        cli.add_argument(key,type=Path)
    cli.add_argument('--require',action='store_true')
    verify(cli.parse_args())
