"""Paired replay on the second reserve. No raw records in the exported score file."""
import argparse
from collections import Counter
from pathlib import Path
from field19 import load,save,digest,letters
from score17 import exact_span,align,omissions
from score19 import paired_data,matrix,tabulate,HAN,LABELS
from additional19 import PANELS
from completion19 import ROOT


def details(rows):
    counts=Counter()
    methods={k:Counter() for k in LABELS}
    for row in rows:
        ref=letters(row['expected'])
        src=letters(row['input'])
        before,prev,extra=align(ref,src)
        spans=[(a,b)for a,b in omissions(prev)if HAN.fullmatch(ref[a:b])]
        trace=row['audit']
        assert not any(v for k,v in trace.items() if 'fallback' in k.lower() or
                       k in ('incompleteCheck','staleAudio'))
        for key in ('reducedConnector','phraseEvidence','wingCheck','junctionReview',
                 'junctionRestored','junctionReplaced','compressedWord','phasePatch','rankConfirmed',
                 'hiddenSpeech','overlap','important','listenFor','manual','accepted','possibleMulti',
                 'verifiedWord','gapReview','gapRestored','spellingVerified'):
            counts[key]+=int(bool(trace.get(key)))
        for k,y in row['output'].items():
            seq=letters(y)
            after,idx,new=align(ref,seq)
            old_good=sum(z>=0 for z in prev)
            correct=sum(z>=0 for z in idx)
            lost=sum(a>=0 and b<0 for a,b in zip(prev,idx,strict=True))
            gained=sum(a<0 and b>=0 for a,b in zip(prev,idx,strict=True))
            assert correct-old_good==gained-lost
            count=methods[k]
            count.update(changed=int(src!=seq),changedButSameDistance=int(src!=seq and before==after),
                        exactHarmed=int(before==0 and after>0),lostMatches=lost,gainedMatches=gained,
                        anyLossOfMatch=int(lost!=0),worse=int(after>before),
                        newlyInserted=sum(max(b-a,0)for a,b in zip(extra,new,strict=True)))
            for a,b in spans:
                left=max(0,a-2)
                right=min(len(ref),b+2)
                ok=exact_span(idx,a,b)
                count.update(n=1,exact=int(ok),exactWithContext=int(exact_span(idx,left,right)),
                             exactWithNoLostMatch=int(ok and lost==0),
                             isolated=int(not after and ok),long=int(b-a>=4),
                             longExact=int(b-a>=4 and ok),gapCharacters=b-a,
                             gapMatches=sum(z>=0 for z in idx[a:b]))
    return dict(trace=dict(counts),methods={k:dict(v)for k,v in methods.items()})


def measure(args):
    audit=load(args.audit)
    assert digest(args.lock)==audit['final']
    policy=load(args.lock)['policy']
    assert audit['additionalEvaluators']['secondary19']==digest(Path(__file__))
    assert policy['evaluators']['score19']==digest(ROOT/'score19.py')
    out={}
    checks={}
    aggregate=[]
    for key in PANELS:
        rows,proof=paired_data(args.work,args.version,key)
        assert (proof['model'],proof['files'],proof['script'])==(
            policy['model'],policy['files'],policy['evaluators']['bench19'])
        control=audit['reserve']['paired'][key]
        assert proof['n']==len(rows)==PANELS[key][1]
        assert proof['labels']==audit['reserve']['addition']['audio'][key]['refs']
        assert all(control[k]==proof[k]for k in ('inputs','observations','audio'))
        assert all(control['outputs'][k]==proof['predictions'][k]for k in ('4B','1.8'))
        checks[key]=proof
        out[key]=tabulate(key,*matrix(rows),True)
        aggregate.extend(rows)
    assert len(aggregate)==audit['reserve']['nAudio']==5200
    out['independent']=tabulate('independent',*matrix(aggregate),True)
    stats=details(aggregate)
    for name,row in stats['methods'].items():
        metrics=out['independent']['metrics'][name]
        assert row.get('n',0)==metrics['hanSpans'] and row.get('exact',0)==metrics['hanRestored']
        assert row['exactHarmed']==metrics['damage'] and row['newlyInserted']==metrics['falseInsertions']
    record=dict(lock=digest(args.audit),panels=out,records=checks,detail=stats,
                evaluation=digest(Path(__file__)),pairedUnit='clip',commonSpeakersPossible=True)
    if args.output.exists():
        assert load(args.output)==record
    else:
        save(args.output,record)
    print('ok',digest(args.output))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('version')
    for s in ('lock','audit','output'):
        p.add_argument(s,type=Path)
    measure(p.parse_args())
