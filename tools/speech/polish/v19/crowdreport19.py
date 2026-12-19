"""Score the independent microphone and correction panels using the original scorers.

Overlap is measured by speaker-specific three-character sequences and
time windows. Its simultaneous turns cannot have a unique written order.
Never pool its CER with single-speaker clips.
"""
from pathlib import Path
import argparse
from field19 import load,save,digest,fingerprint,data
from score19 import matrix,tabulate,paired_data
from secondary19 import details
from arraysets19 import SINGLE,MIXED
from turnreserve19 import NAME
from localization19 import evaluate
from sidebench19 import replay,summarize

ROOT=Path(__file__).resolve().parent


def validate(args):
    policy=load(args.lock)['policy']
    audit=load(args.audit)
    assert digest(args.lock)==audit['final']
    for name in ('score19','bench19','sidebench19','localization19','record19'):
        assert policy['evaluators'][name]==digest(ROOT/(name+'.py'))
    for name in ('secondary19','crowdreport19','turnreserve19','arraysets19'):
        assert audit['additionalEvaluators'][name]==digest(ROOT/(name+'.py'))
    return policy,audit


def protected(args,policy,audit,tag):
    rows,proof=paired_data(args.work,args.version,tag)
    assert (proof['model'],proof['files'],proof['script'])==(
            policy['model'],policy['files'],policy['evaluators']['bench19'])
    if tag==NAME:
        expected=audit['oral']
        info=expected['info']
        targets=expected['controls']
        n=info['total']
    else:
        expected=audit['rooms']['paired'][tag]
        info=audit['rooms']['panels'][tag]
        targets=expected['outputs']
        n=info['n']
        assert proof['labels']==info['references']
    assert proof['n']==len(rows)==n
    assert fingerprint(data(args.work,tag))==info['manifest']
    for field in ('inputs','observations','audio'):
        assert proof[field]==expected[field]
    for arm in ('1.8','4B'):
        assert proof['predictions'][arm]==targets[arm]
    for row in rows:
        assert not any(v for k,v in row['audit'].items() if 'fallback' in k.lower() or
                       k in ('incompleteCheck','staleAudio'))
    return rows,proof


def run(args):
    policy,audit=validate(args)
    if args.action=='replay':
        from bench19 import runtime
        assert runtime(args.model)==policy['files']
        args.panels=[MIXED]
        return replay(args)
    panels,detail,records={},{},{}
    for name in (SINGLE,NAME):
        rows,records[name]=protected(args,policy,audit,name)
        panels[name]=tabulate(name,*matrix(rows),True)
        detail[name]=details(rows)
    _,records[MIXED]=protected(args,policy,audit,MIXED)
    side=load(args.work/'side'/args.version/(MIXED+'.json'))['spec']
    assert side['code']==policy['files'] and side['model']==policy['model']
    assert side['script']==policy['evaluators']['sidebench19']
    sides=summarize(args.work,args.version,MIXED)
    mixed=evaluate(args.work,MIXED,args.version)
    assert mixed['proof']==records[MIXED]
    proof=dict(lock=digest(args.audit),panels=panels,detail=detail,records=records,
               overlap=mixed,side=sides,script=digest(Path(__file__)))
    if args.output.exists():
        assert load(args.output)==proof
    else:
        save(args.output,proof)
    print('confirmed',digest(args.output))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('action',choices=['score','replay'])
    p.add_argument('version')
    for name in ('work','model','sayit','lock','audit','output'):
        p.add_argument(name,type=Path)
    run(p.parse_args())
