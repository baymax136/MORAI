"""Report unflagged and flagged repair separately from unaltered speech."""
from collections import Counter
from pathlib import Path
from cuts19 import panel,identity
from field19 import load,save,digest,fingerprint
from score17 import measure,letters,align,reference_gaps,exact_span


def results(args,split):
    inputs=panel(args,split)
    key=identity(inputs)
    folder=args.work/'cuts'
    info=load(folder/args.version/(split+'.json'))
    assert info['key']['source']==key and info['outputs']==fingerprint(info['rows'])
    evidence=dict(info['key'],evaluated=info['outputs'])
    def compare(name):
        obj=load(folder/(split+'-'+name+'.json'))
        assert obj['source']==key and obj['outputs']==fingerprint(obj['rows'])
        evidence[name]=obj['outputs']
        return obj['rows']
    records=[]
    for src,a,b,c in zip(inputs,compare('4B'),compare('1.8'),info['rows'],strict=True):
        out={'draft':src['input'],'4B':a['text'],'1.8':b['text'],'1.8-flag':b['marked'],
             'text':c['plain'],'auto':c['text'],'flag':c['marked'],'intact':src['packet']['heard'][0]}
        row={k:v for k,v in src.items() if k not in ('packet','pcm')}
        records.append(dict(**row,ms={},output=out,audit=c['audit'],flag=c['flag']))
    return records,evidence


def summary(rows):
    if not rows:
        return {}
    scores={name:measure(rows,name) for name in rows[0]['output']}
    tally=Counter()
    for r in rows:
        x,ref=map(letters,(r['input'],r['expected']))
        gaps=reference_gaps(r,align(ref,x)[1])
        detector=bool(r['audit'].get('detected'))
        clear=align(ref,letters(r['output']['intact']))[1]
        got=align(ref,letters(r['output']['auto']))[1]
        for l,u in gaps:
            recoverable=exact_span(clear,l,u)
            ok=exact_span(got,l,u)
            tally.update(inClean=int(recoverable),inBoth=int(ok and recoverable),onlyAuto=int(ok and not recoverable))
        tally.update(triggered=int(detector),triggeredGap=int(detector and bool(gaps)),
                     intervalsOnTriggered=len(gaps) if detector else 0,accepted=int(r['audit'].get('accepted',0)),
                     manual=int(r['audit'].get('manual',0)))
    return dict(scores=scores,trace=dict(tally))


def main(args):
    report={}
    original=load(args.parent/'audio18.json')
    for name in args.splits:
        rows,proof=results(args,name)
        r=summary(rows)
        print(name,proof['model'],r['trace'])
        for mode,m in r['scores'].items():
            print(mode,*[m[k] for k in 'n cer exact clean damage better worse restored spans longRestored longSpans falseInsertions'.split()])
        if name in ('legacy','fresh'):
            for k,q in [('1.8','1.8+auto'),('1.8-flag','1.8+marked'),('4B','4B')]:
                for metric in ('n','cer','exact','clean','damage','restored','spans','edits','worse'):
                    assert r['scores'][k][metric]==original['summary'][name][q][metric],(name,k,metric,r['scores'][k][metric])
        strata={k:{v:summary([a for a in rows if a[k]==v]) for v in sorted({a[k] for a in rows})}
                for k in (('panel','gap') if name=='absent' else ('panel','condition'))}
        report[name]=dict(proof=proof,**r,subsets=strata)
    if args.output:
        save(args.output,dict(panels=report,scoring=digest(Path(__file__))))
