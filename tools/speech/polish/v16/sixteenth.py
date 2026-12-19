"""MORAI-Polish 1.6 with an optional shared-weight CUDA semantic engine."""
from fifteenth import Editor as Prior,digest,interrupted,FAIL
from recovery16 import Recovery
from plan16 import plan
class Editor(Prior):
    edition='1.6'

    def __init__(self,folder,threads=4,backend='auto'):
        super().__init__(folder,threads)
        self.semantic=Recovery(self.folder,self.config,self.threads,self.index,backend)

    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        self.semantic.local.audio=reviews is not None
        self.semantic.local.original=text
        try:
            result,stats=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
            backend=self.semantic.provider
            if backend.device=='cuda':stats['cudaLoaded']=1
            if backend.failures:stats['backendFallback']=backend.failures
            if backend.request=='cuda' and stats.get('semanticFallback'):raise RuntimeError('CUDA semantic processing failed')
            return result,stats
        finally:
            self.semantic.local.audio=False
            self.semantic.local.original=None

    def plan(self,segments,limit=3,audio_ms=14500):
        try:return plan(self.index,segments,limit,audio_ms,self.semantic.locate)
        except FAIL:
            if self.semantic.provider.request=='cuda':raise
            return super().plan(segments,limit,audio_ms)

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
