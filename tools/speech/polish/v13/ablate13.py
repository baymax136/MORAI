"""Keep the full 1.3 policy and listening decisions. Change only the two learned graphs."""
import argparse
import json
from pathlib import Path
from hashlib import sha256

from bench13 import ALL, SIZES, Previous, rows, read, metrics, key, letters
from thirteenth import Editor, digest


class OriginalWeights(Editor):
    # These loaders expose the same parameter interface and validate the original files.
    edition='1.2'
    __init__=Previous.__init__


def evaluate(work, previous, out):
    original=OriginalWeights(previous/'model')
    current=Editor(out/'model')
    original.config['stage']=current.config['stage']
    original.index=current.index
    for m in (original,current):
        m.warm()
    for file in ('vocab.json','morai-polish.onnx','morai-anchor.onnx'):
        assert digest(original.folder/file)==digest(current.folder/file)
    assert original.config['tokens']==current.config['tokens']
    info=dict(previous=original.config['checkpoint'],current=current.config['checkpoint'],panels={})
    for k in ALL:
        norm=key if k in ('text','voice','pairs') else letters
        ref=read(out/(k+'.json'))
        assert ref['model']==info['current']
        tests=rows(work,k)
        assert len(tests)==SIZES[k]
        inputs={str(i):r['input'] for i,r in enumerate(tests) if r['input'].strip()}
        assert sha256(json.dumps(inputs,ensure_ascii=False).encode()).hexdigest()==ref['inputs']
        changed=better=worse=gain=loss=0
        for r in tests:
            audio=r['path'].read_bytes() if 'path' in r else None
            o=r['output']={}
            for tag,model in [('before',original),('after',current)]:
                o[tag],s=model.analyze(r['input'],segments=r.get('segments'),pcm=audio,reviews=r.get('reviews'))
                assert not s.get('badTiming') and not s.get('fallback') and not s.get('proposalFallback')
            a,b,y=map(norm,[o['before'],o['after'],r['expected']])
            if a!=b:
                from validation import distance
                changed+=1
                gain+=int(b==y)
                loss+=int(a==y)
                better+=int(distance(b,y)<distance(a,y))
                worse+=int(distance(b,y)>distance(a,y))
        before,after=(metrics(tests,tag,norm) for tag in ('before','after'))
        assert after==ref['summary']['all']['1.3'],(k,after)
        info['panels'][k]=dict(before=before,after=after,changed=changed,better=better,worse=worse,
                               gain=gain,loss=loss)
        print(k,changed,before['exact'],after['exact'],better,worse,flush=True)
    (out/'ablation.json').write_text(json.dumps(info,indent=2),'utf8')


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for k in ('work','previous','out'):
        p.add_argument(k,type=Path)
    a=p.parse_args()
    evaluate(a.work,a.previous,a.out)
