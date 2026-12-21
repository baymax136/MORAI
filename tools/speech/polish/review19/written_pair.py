"""Pair an unseen authored panel with the frozen first-round test harness."""
import argparse
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
if str(HERE.parent/'v19') not in sys.path:
    sys.path.insert(0,str(HERE.parent/'v19'))
from field19 import digest, fingerprint, h, load, save
from trialgate19 import once
import written19 as written

NAME='safetytest19'
CONTENT='c30a4fb4fe2804f6da94fc1dbc947242f4ae218180c6ae1f0b6c48d05fc2aee6'
TASK='583d4075d4dd36e291ad154e4475f6bb937bb4d99df1c08e20d727d3819c9e54'


@contextmanager
def panel():
    # Only the input directory changes. The existing selectors, request
    # normalization, per-model process isolation and scoring remain intact.
    old=written.HERE
    try:
        written.HERE=HERE
        yield
    finally:
        written.HERE=old


def inventory(work, parent):
    task=digest(HERE/(NAME+'.json'))
    assert task==TASK
    with panel():
        rows=written.authored(NAME)
    assert len(rows)==432 and fingerprint(rows)==CONTENT
    def codes(inputs):
        return {h(z[k]) for z in inputs for k in ('input','expected')}
    fresh=codes(rows)
    names=sorted({*written.history(parent), *[f.name[:-10]for f in (work/'written').glob('*19.lock.json')
                  if f.name!=NAME+'.lock.json']})
    other={k:len(fresh&codes(written.tests(parent,k)))for k in names}
    pools={}
    for k in [*written.REGISTRIES,'round5/text-revision','dual4']:
        registry=load(work/k/'registry.json')
        pools[k]=len(fresh&set(sum(registry.values(),[])))
    assert not any(other.values()) and not any(pools.values())
    return dict(task=task,content=fingerprint(rows),counts=dict(Counter(z['group']for z in rows)),
                n=len(rows),previous=other,training=pools,hashes=len(fresh),
                inputs=fingerprint([z['input']for z in rows]))


def main():
    if not __debug__:raise RuntimeError('Assertions required')
    cli=argparse.ArgumentParser(description=__doc__)
    for k in ('work','parent','root','sayit'):
        cli.add_argument(k,type=Path)
    cli.add_argument('task',choices=('lock','1.8','4B','1.9'))
    cli.add_argument('--version')
    cli.add_argument('--model',type=Path)
    args=cli.parse_args()
    args.panels=[NAME]
    ref=inventory(args.work,args.parent)
    path=args.work/'written'/(NAME+'.lock.json')
    if args.task=='lock':
        once(path,ref)
        print(digest(path),ref['n'],ref['content'])
        return
    assert load(path)==ref
    if args.task=='1.9' and (not args.model or not args.version):
        raise ValueError('Provide the signature and model version for this candidate')
    with panel():
        written.run(args)


if __name__=='__main__':
    main()

