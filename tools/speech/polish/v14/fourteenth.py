"""MORAI-Polish 1.4. Preserve the existing timing and explicit safety rules."""
import argparse,sys,base64,re,json
from pathlib import Path
from collections import Counter
from thirteenth import Editor as Prior,overlay,assemble,FAIL,digest,interrupted,LITERAL,REPEAT,LITERAL_CONTEXT
from phonetic13 import difference,clean,evidence,fixed,forbidden,PARTICLES
from senses14 import candidates,PAIRS,LITERALS,tag
from select14 import plan,contraction
from prompt13 import prompt
from context12 import safe_change,WORDS,NUMBER
from cadence import align

def alternatives(index,source,voices):
    mapping=[m.start() for m in re.finditer('[一-鿿a-zA-Z0-9]',source)]
    for (s,e,b),count in difference(source,voices).items():
        if count!=2:continue
        i,j=mapping[s],mapping[e-1]+1
        a=source[i:j]
        if len(a)!=len(b) or fixed(a+b) or index.distance(a,b)>1:continue
        if len(a)==1 and any(c in (PARTICLES|set('他她它')) for c in a+b):continue
        # Prefer the largest supported spelling with the same left and right anchors.
        options=[]
        for size in range(max(2,j-i),5):
            for l in range(max(0,j-size),min(i,len(source)-size)+1):
                r=l+size
                old=source[l:r]
                new=source[l:i]+b+source[j:r]
                quality=index.words.get(new,0)
                if quality>=5 and quality>=index.words.get(old,0)+2:
                    options.append((quality+4*size,l,r,new))
        if options:
            _,l,r,new=max(options)
            # Unchanged known words require contextual support instead of a frequency prior.
            if source[l:r] not in index.words and index.support(source,i,j)<index.words[new]+4*(len(new)-2):
                yield l,r,new

class Editor(Prior):
    edition='1.4'

    def plan(self,segments,limit=3,audio_ms=14500):
        return plan(self.index,segments,limit,audio_ms)

    def revise(self,text,heard,stats):
        if not text or len(text)>3072 or forbidden(text) or LITERALS.search(text):return text
        out=list(text)
        used=set()
        def decision(x,y,left,right,mode):
            stats['contextChecks']+=1
            return self.confidence(prompt(x,y,left[-16:]+x+right[:16],mode,self.fast.vocab),len(x))
        for i,j,y,mode in candidates(text):
            if stats['contextChecks']>=14:break
            x=text[i:j]
            if fixed(x+y) or any(k in used for k in range(i,j)):continue
            left,right=text[:i],text[j:]
            if not safe_change(text,left+y+right):continue
            if any(c.isascii() and c.isalnum() for c in left[-1:]+right[:1]):continue
            p=decision(x,y,left,right,mode)
            reverse=decision(y,x,left,right,'辨义原合')
            if p<.76 or reverse>.25 or p-reverse<.58:
                stats['senseDeferred']+=1
                continue
            out[i:j]=y
            used.update(range(i,j))
            stats['senseAccepted']+=1
        if heard:
            for i,j,y in alternatives(self.index,text,heard):
                x=text[i:j]
                if stats['contextChecks']>=16:break
                if (x in PAIRS or any(k in used for k in range(i,j)) or fixed(x+y) or
                    WORDS.search(text[max(0,i-2):j+2]) or not safe_change(text,text[:i]+y+text[j:])):continue
                p=decision(x,y,text[:i],text[j:],'听写生词')
                if p>=.83 and decision(y,x,text[:i],text[j:],'听写有词')<.23:
                    stats['soundAccepted']+=1
                    out[i:j]=y
                    used.update(range(i,j))
        return ''.join(out)

    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        base,trace=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)
        if (not text.strip() or LITERAL.search(text) or REPEAT.search(text) or LITERAL_CONTEXT.search(text)
                or any(trace.get(k) for k in ('literal','protected','veto','badTiming','fallback','proposalFallback'))):
            return base,trace
        stats=Counter(trace)
        try:
            if segments:
                if len(segments)>160 or assemble(text,segments,{}) is None:return base,trace
                variants=evidence(segments,pcm,reviews,Counter())
                updates={}
                for i,r in enumerate(segments):
                    v=self.revise(r['text'],variants.get(i,()),stats)
                    if v!=r['text']:updates[i]=v
                result=overlay(base,segments,updates,stats)
                for i,heard in variants.items():
                    if i in updates:continue
                    src=segments[i]['text']
                    compact=contraction(src)
                    if not compact or len(heard)!=2 or not all(clean(z)==clean(compact) for z in heard):continue
                    # Require both full re-decodes to agree on every other symbol. Never search-and-replace
                    # across a reformatted segment or a repeated occurrence elsewhere in the draft.
                    if result.count(src)==1 and text.count(src)==1:
                        result=result.replace(src,compact,1)
                        stats['confirmedDuplicate']+=1
            else:
                result=self.revise(base,(),stats)
            if not safe_change(base,result):return base,trace
            stats['generated']+=stats['contextChecks']
            return result,dict(stats)
        except FAIL:
            stats['proposalFallback']+=1
            return base,dict(stats)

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
