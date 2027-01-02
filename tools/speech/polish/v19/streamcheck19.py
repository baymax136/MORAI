"""Validate the full 3.2 s block study and report the paired aggregate."""
from collections import Counter
from pathlib import Path
import argparse
from field19 import load,digest,save
from stream19 import verify,SPLITS
from blockbench19 import paired
from score19 import matrix,tabulate,letters
from score17 import align,omissions,exact_span


def run(args):
    audit=load(args.audit)
    record=load(args.lock)
    assert audit['final']==digest(args.lock)
    assert audit['additionalEvaluators']['streamcheck19']==digest(Path(__file__))
    assert audit['blocks']==verify(args.work)
    policy=record['policy']
    for k in ('score19','blockbench19','chunks19'):
        assert policy['evaluators'][k]==digest(Path(__file__).with_name(k+'.py'))
    collected=[]
    panels={}
    counts=Counter()
    for tag in SPLITS:
        base=audit['blocks']['panels'][tag]
        rows,proof=paired(args,tag)
        assert len(rows)==base['n']
        assert proof['inputs']['texts']==base['inputs']
        assert proof['calls']==base['calls'] and proof['retries']==base['retries']
        systems=proof['predictors']
        assert systems['auto']['model']==policy['model'] and systems['auto']['files']==policy['files']
        assert all(systems[key]['outputs']==base[key]for key in ('1.8','4B'))
        per=Counter()
        for case in rows:
            ref=letters(case['expected'])
            flags=case['audit']
            assert not any(v for k,v in flags.items()if 'fallback' in k.lower() or
                           k in ('incompleteCheck','staleAudio'))
            for name in ('verifiedJoin','localSeam','boundaryRead','repeatedNoun','important'):
                per[name]+=int(bool(flags.get(name)))
            paths={k:align(ref,letters(v))[1] for k,v in case['output'].items()}
            for a,b in omissions(paths['Qwen']):
                if not all('一'<=v<='鿿' for v in ref[a:b]):
                    continue
                k='clear' if exact_span(paths['whole'],a,b) else 'difficult'
                per[k]+=1
                for engine,path in paths.items():
                    per[k+'/'+engine]+=int(exact_span(path,a,b))
        panels[tag]=dict(**tabulate(tag,*matrix(rows),True),proof=proof,byWhole=dict(per))
        counts.update(per)
        collected.extend(rows)
    assert len(collected)==audit['blocks']['total']==4735
    main=tabulate('blocks',*matrix(collected),True)
    for key,obj in main['metrics'].items():
        assert counts['clear/'+key]+counts['difficult/'+key]==obj['hanRestored']
        assert counts['clear']+counts['difficult']==obj['hanSpans']
    result=dict(panels=panels,aggregate=main,byWhole=dict(counts),script=digest(Path(__file__)),
                audit=digest(args.audit),sameAudioAsOtherPanels=True)
    if args.output.exists():
        assert load(args.output)==result
    else:
        save(args.output,result)
    print('ok',digest(args.output))


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    for key in ('work','lock','audit','output'):
        p.add_argument(key,type=Path)
    p.add_argument('--version',default='release')
    run(p.parse_args())
