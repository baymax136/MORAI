"""Audio-capable wrapper. Use the frozen 1.6 editor first, then validate audio-only edits."""
from sixteenth import Editor as Frozen,FAIL

class Editor(Frozen):
    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        result,stats=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        if (reviews and not terms and isinstance(segments,(list,tuple))
            and any(isinstance(s,dict) and s.get('truncated') is True for s in segments)
            and not any(stats.get(k) for k in ('literal','protected','veto','badTiming','fallback',
                        'senseDeferred','proposalFallback','semanticFallback','omissionRestored'))):
            try:
                from loss16 import repair
                result=repair(self.semantic,text,result,segments,pcm,reviews,stats)
            except FAIL:
                stats['streamFallback']=1
        if (reviews and not terms and isinstance(segments,(tuple,list)) and len(segments)==1
            and isinstance(segments[0],dict) and not segments[0].get('truncated')
            and not any(stats.get(k) for k in ('literal','protected','veto','badTiming','fallback',
                          'senseDeferred','proposalFallback','semanticFallback','omissionRestored'))):
            try:
                from speechvote16 import reconcile
                result=reconcile(self.semantic,text,result,segments,pcm,reviews,stats)
            except FAIL:
                stats['streamFallback']=1
        return result,stats

import argparse,sys,base64,json
from pathlib import Path
def main():
    p=argparse.ArgumentParser()
    p.add_argument('--model',type=Path,default=Path(__file__).parent)
    p.add_argument('--threads',type=int,default=4)
    p.add_argument('--jsonl',action='store_true')
    p.add_argument('--backend',choices=['cpu','cuda','auto'],default='auto')
    a=p.parse_args()
    editor=Editor(a.model,a.threads,a.backend)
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
