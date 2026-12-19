"""MORAI-Polish 1.5. Open lexical correction above the existing timing and repair editor."""
from collections import Counter
from fourteenth import Editor as Prior,digest,interrupted,FAIL,LITERAL,LITERAL_CONTEXT,REPEAT
from semantic15 import Semantic,LITERAL as SENSITIVE
from phonetic13 import evidence,forbidden
from thirteenth import assemble
from context12 import safe_change

class Editor(Prior):
    edition='1.5'

    def __init__(self,folder,threads=4):
        super().__init__(folder,threads)
        self.semantic=Semantic(self.folder,self.config,self.threads,self.index)

    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        base,trace=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        if (not text.strip() or LITERAL.search(text) or REPEAT.search(text) or LITERAL_CONTEXT.search(text)
            or any(trace.get(k) for k in ('literal','protected','veto','badTiming','senseDeferred','fallback','proposalFallback'))):
            return base,trace
        stats=Counter(trace)
        try:
            draft=base
            if (reviews and segments and pcm is not None and not terms and not forbidden(text) and
                    not SENSITIVE.search(text) and assemble(text,segments,{}) is not None):
                variants=evidence(segments,pcm,reviews,Counter())
                for i,heard in variants.items():
                    src=segments[i]['text']
                    if not src or draft.count(src)!=1 or text.count(src)!=1:continue
                    full=self.semantic.restore(src,heard,stats)
                    if full!=src:
                        candidate=draft.replace(src,full,1)
                        if safe_change(draft,candidate):draft=candidate
            result=self.semantic.repair(draft,stats,terms)
            stats['generated']+=stats['semanticWindows']
            return result,dict(stats)
        except FAIL:
            stats['semanticFallback']+=1
            return base,dict(stats)
import argparse,sys,base64,json
from pathlib import Path
def main():
    p=argparse.ArgumentParser()
    p.add_argument('--model',type=Path,default=Path(__file__).parent)
    p.add_argument('--threads',type=int,default=4)
    p.add_argument('--jsonl',action='store_true')
    a=p.parse_args()
    editor=Editor(a.model,a.threads)
    if not a.jsonl:
        print(editor.polish(sys.stdin.buffer.read().decode('utf8').strip()))
        return
    for raw in sys.stdin.buffer:
        try:
            item=json.loads(raw)
            if item.get('planOnly') is True:
                print(json.dumps(dict(plan=editor.plan(item.get('segments')))),flush=True)
                continue
            pcm=base64.b64decode(item['pcm16'],validate=True) if 'pcm16' in item else None
            s,counts=editor.analyze(item['text'],segments=item.get('segments'),pcm=pcm,reviews=item.get('reviews'),terms=item.get('terms'))
            result=dict(text=s,stats=counts)
        except (TypeError,ValueError,KeyError,AttributeError):
            result=dict(error='Invalid input')
        print(json.dumps(result),flush=True)


if __name__=='__main__':
    main()

