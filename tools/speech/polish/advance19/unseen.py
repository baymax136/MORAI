"""Keep the fourth authored reserve and its caches outside all earlier trials."""
from collections import Counter
from contextlib import contextmanager
from pathlib import Path
import argparse
import sys

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'review19'))
from field19 import digest, fingerprint, h, load
from trialgate19 import once
sys.path.append(str(HERE.parent/'quality19'))
import text_protocol
import written_pair
import written19 as written

NAME = 'openvoice19'
CONTENT = 'baff181009c96adf2cc04b5c4c67337c9429429e26486fc379902042a0093baa'
TASK = 'ad4118af83700d3c293aab297bbd4313f552a9ec5ac6ee384bf6824cf872c480'


@contextmanager
def panel():
    old=written.HERE
    try:
        written.HERE=HERE
        yield
    finally:
        written.HERE=old


def inventory(work,parent):
    task=digest(HERE/(NAME+'.json'))
    assert task==TASK
    with panel():
        rows=written.authored(NAME)
    assert len(rows)==410 and fingerprint(rows)==CONTENT

    def codes(inputs):
        return {h(z[k]) for z in inputs for k in ('input','expected')}

    fresh=codes(rows)
    names=sorted({*written.history(parent), *[f.name[:-10]for f in (work/'written').glob('*19.lock.json')
                  if f.name!=written_pair.NAME+'.lock.json']})
    other={k:len(fresh&codes(written.tests(parent,k))) for k in names}
    with written_pair.panel():
        other[written_pair.NAME]=len(fresh&codes(written.tests(parent,written_pair.NAME)))
    with text_protocol.panel():
        other[text_protocol.NAME]=len(fresh&codes(written.tests(parent,text_protocol.NAME)))
    pools={}
    for k in [*written.REGISTRIES,'round5/text-revision','dual4']:
        registry=load(work/k/'registry.json')
        pools[k]=len(fresh&set(sum(registry.values(),[])))
    assert not any(other.values()) and not any(pools.values()),(other,pools)
    return dict(task=task,content=fingerprint(rows),counts=dict(Counter(z['group'] for z in rows)),
                n=len(rows),previous=other,training=pools,hashes=len(fresh),
                inputs=fingerprint([z['input'] for z in rows]))


def main():
    if not __debug__:
        raise RuntimeError('Run with assertions enabled')
    p=argparse.ArgumentParser(description=__doc__)
    for k in ('work','parent','root','sayit'):
        p.add_argument(k,type=Path)
    p.add_argument('task',choices=('lock','1.8','4B','1.9'))
    p.add_argument('--version')
    p.add_argument('--model',type=Path)
    a=p.parse_args()
    a.panels=[NAME]
    ref=inventory(a.work,a.parent)
    a.work=a.work/'fourth19'
    path=a.work/'written'/(NAME+'.lock.json')
    if a.task=='lock':
        once(path,ref)
        print(digest(path),ref['n'],ref['content'])
        return
    assert load(path)==ref
    if a.task=='1.9' and (not a.model or not a.version):
        raise ValueError('Expected a signature and model')
    with panel():
        written.run(a)


if __name__=='__main__':
    main()
