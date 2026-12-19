"""MORAI-Polish 1.7. Dictation is faithful by default, with optional audio review."""
import argparse
import base64
import json
from pathlib import Path
import re
import sys

import audio17
from context12 import MODAL, safe_change
from engine import NOT, REPEAT
from faithful16 import decision
from phonetic13 import HAN, clean, forbidden
from recovery17 import Recovery, changed_region
from semantic15 import LITERAL
from sixteenth import Editor as Prior, FAIL, digest, interrupted

# A hesitant sound inside a continuing utterance is different from an
# acknowledgement, a question or a quoted example.
HESITATION = re.compile(r'(?:(?<=[一-鿿，、,])|^)[嗯呃]{1,2}[，,]?(?=[一-鿿]{2})')


class Editor(Prior):
    edition = '1.7'

    def __init__(self, folder, threads=4, backend='auto', *, faithful=True):
        super().__init__(folder,threads,backend)
        self.semantic = Recovery(self.folder,self.config,self.threads,self.index,backend)
        self.faithful = faithful

    def plan(self, segments, limit=3, audio_ms=14500, *, full=False):
        return audio17.plan(self.semantic,segments,limit,audio_ms,full=full)

    def preserve(self, text, out, trace, terms):
        if out==text:
            return text
        if terms and isinstance(terms,(list,tuple)):
            if any(isinstance(t,str) and t and text.count(t)!=out.count(t) for t in terms):
                trace['keepTerm']=1
                return text
        reason = decision(text,out,trace)
        x,y = clean(text),clean(out)
        # An inferred question mark can create a new apparent alternative
        # ("还是…？"). Do not let punctuation alone change the speech act
        # or prevent a later, acoustically supported repair.
        if x==y and forbidden(out) and not forbidden(text):
            trace['keepModality']=1
            return text
        if x!=y and (not safe_change(text,out) or any(r.findall(text)!=r.findall(out) for r in (NOT,MODAL))):
            reason = 'keepCritical'
        if (reason=='unconfirmedReading' and not terms and 6<=len(x)<=86 and not forbidden(text)
                and not LITERAL.search(text) and HAN.fullmatch(x+y)):
            i,j,k = changed_region(x,y)
            if (j==k and 1<=j-i<=2 and self.index.distance(x[i:j],y[i:j])==0
                    and audio17.safe(x,i,j,y[i:j]) and self.semantic.evidence(x,y)>=.97):
                trace['rankedReading']=1
                return out
        if reason:
            trace[reason]=1
            return text
        return out

    def analyze(self, text, *, segments=None, pcm=None, reviews=None, terms=None, faithful=None):
        keep = self.faithful if faithful is None else faithful
        result,trace = super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        try:
            if keep:
                result = self.preserve(text,result,trace,terms)
            if reviews:
                result = audio17.reconcile(self.semantic,text,result,segments,pcm,reviews,trace,terms)
            if (keep and not terms and not any(trace.get(k) for k in audio17.SKIP)
                    and 7<=len(text)<=256 and not LITERAL.search(text) and not forbidden(text)
                    and not REPEAT.search(text) and not re.search('语气词|口头禅|语助词|念|应声|答应',text)):
                revised = HESITATION.sub('',result)
                if (revised!=result and safe_change(result,revised) and len(clean(revised))>=6
                        and len(result)-len(revised)<=4):
                    trace['hesitation']=1
                    result=revised
        except FAIL:
            if self.semantic.provider.request=='cuda':
                raise
            trace['semanticFallback']=1
            return text,trace
        return result,trace


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--model',type=Path,default=Path(__file__).parent)
    p.add_argument('--threads',type=int,default=4)
    p.add_argument('--jsonl',action='store_true')
    p.add_argument('--tidy',action='store_true')
    p.add_argument('--backend',choices=['cpu','cuda','auto'],default='auto')
    a=p.parse_args()
    editor=Editor(a.model,a.threads,a.backend,faithful=not a.tidy)
    if not a.jsonl:
        out=editor.polish(sys.stdin.buffer.read().decode('utf8').strip())
        sys.stdout.buffer.write((out+'\n').encode('utf8'))
        return
    for raw in sys.stdin.buffer:
        try:
            item=json.loads(raw)
            if item.get('planOnly') is True:
                result=dict(plan=editor.plan(item.get('segments'),full=item.get('full') is True))
            else:
                pcm=base64.b64decode(item['pcm16'],validate=True) if 'pcm16' in item else None
                s,counts=editor.analyze(item['text'],segments=item.get('segments'),pcm=pcm,
                                        reviews=item.get('reviews'),terms=item.get('terms'))
                result=dict(text=s,stats=counts)
        except (TypeError,ValueError,KeyError,AttributeError):
            result=dict(error='Invalid input')
        print(json.dumps(result),flush=True)


if __name__=='__main__':
    main()

