"""MORAI-Polish 0.8. Uses the frozen 0.7 generator interface and the same fast path."""
import argparse
import base64
from collections import Counter
import json
from pathlib import Path
import re
import sys
import threading
import onnxruntime as ort
from engine import (Editor as Previous, FastEditor, digest, interrupted, cuts, valid_drop,
                    valid_change, REPEAT, STRONG, NOT, LITERAL_CONTEXT)
from polish import LITERAL, RISK
from codec import LEX, MARKS, NORMAL, split
from cadence import align
from stitch import joins
from clause_policy import SENSES, META
from turns import CUE8, UNSAFE, SECRET, STUTTER, DOUBLE, hesitation, slot


def positions(text):
    return [p for p in LEX.finditer(text) if NORMAL.get(p[0],p[0]) not in MARKS and p[0]!='\n']


def context_patches(w,m,support,terms):
    # A decoder can abstain even with positive token evidence. Require two
    # different nearby topic cues and exclude the original sense and literals.
    text=''.join(w)
    if META.search(text):
        return
    for wrong,right in terms:
        if wrong not in SENSES or wrong not in text or len(wrong)<2:
            continue
        changed=[i for i,(a,b) in enumerate(zip(wrong,right)) if a!=b]
        if len(changed)!=1:
            continue
        yes,no=SENSES[wrong]
        for j in range(len(w)-len(wrong)+1):
            if ''.join(w[j:j+len(wrong)])!=wrong or any(m[j:j+len(wrong)-1]):
                continue
            k=j+changed[0]
            context=''.join(w[max(0,j-16):j+len(wrong)+16])
            if (not re.search(no,context) and len(set(re.findall(yes,context)))>=2 and
                support[k,2]>.44 and support[k,1]<.05 and not STRONG.search(context)):
                yield k,k+1,right[changed[0]]


def guarded(text):
    # Leave an explicit rejection or a conditional contrast intact. The legacy
    # formatter must not undo this decision later on.
    for sentence in re.split('[。！？；\\n]',text):
        if re.search(r'([一-鿿]{2,14})[，, ]*\1[，, ]*(?:可就|就要|也要|就得|才能|才算|也是|都得|还得看|的意思|的原因)',sentence):
            return True
        if CUE8.search(sentence) and (UNSAFE.search(sentence) or SECRET.search(sentence) or
                STRONG.search(sentence) or re.search('不对.{1,12}也不对|不对.{0,3}(?:别|不|但|怎么|那就别)',sentence)):
            return True
    return False


class Editor(Previous):
    edition='0.8'
    def __init__(self,folder,threads=4):
        self.folder=Path(folder)
        cfg=self.config=json.loads((self.folder/'generator.json').read_text('utf8'))
        if cfg.get('version')!='0.8':
            raise ValueError('Expected MORAI-Polish 0.8')
        for file in ('vocab.json','morai-polish.onnx','morai-anchor.onnx'):
            if digest(self.folder/file)!=cfg['files'][file]:
                raise ValueError('Invalid fast path')
        self.fast=FastEditor(self.folder,threads)
        self.threads=threads
        self._model=None
        self._lock=threading.Lock()
        terms=json.loads((self.folder/'vocab.json').read_text('utf8'))['contextTerms']
        self.terms=[(wrong,right) for right,bads in terms.items() for wrong in bads if len(wrong)==len(right)]
        self.bad=re.compile('|'.join(re.escape(x[0]) for x in self.terms))

    def trigger(self,w,m,g):
        if super().trigger(w,m,g):
            return True
        s=''.join(w)
        if len(w)<4 or REPEAT.search(s):
            return False
        return bool(CUE8.search(s) or any(x==y and x in STUTTER for x,y in zip(w,w[1:])))

    def polish(self,text,*,segments=None,pcm=None,reviews=None):
        return self.analyze(text,segments=segments,pcm=pcm,reviews=reviews)[0]

    def analyze(self,text,*,segments=None,pcm=None,reviews=None):
        stats=Counter()
        if not text.strip() or LITERAL.search(text):
            return text,dict(literal=1)
        if guarded(text) or REPEAT.search(text) or LITERAL_CONTEXT.search(text):
            return text,dict(protected=1)
        w,m=split(text)
        if not w:
            return text,dict(literal=1)
        try:
            g,counts=align(text,segments,pcm)
            stats.update(counts)
        except (ValueError,KeyError,TypeError,IndexError,OverflowError,BufferError,AttributeError):
            g=[None]*len(w)
            stats['badTiming']=1
        pos=positions(text)
        if len(pos)!=len(w):
            return text,dict(unmapped=1)
        if segments and pcm is not None and not stats['badTiming'] and len(segments)>1:
            # Optional ASR evidence supplements the earlier exact clipped-prefix path.
            extra=list(joins(segments,pcm,reviews,stats)) if reviews else []
            trims=list(interrupted(segments,pcm))
            trims=[(a,b) for a,b in trims if not any(a<d and b>c for c,d in extra)]
            if trims or extra:
                for first,last in sorted(trims+extra,reverse=True):
                    text=text[:pos[first].start()]+text[pos[last].start():]
                    del g[first:last]
                    g[first]=None
                stats['joined']=len(trims)+len(extra)
                w,m=split(text)
                pos=positions(text)
                if len(w)!=len(g) or len(w)!=len(pos):
                    return self.fast.polish(text),dict(fallback=1)
        boundaries=[j for j,ms in enumerate(g) if j and ms is not None and ms>=3500
                    and any(w[j-k:j]==w[j:j+k] for k in range(2,min(18,j,len(w)-j)+1))]
        if boundaries:
            stats['separate']=len(boundaries)
            at=[0]+[pos[j].start() for j in boundaries]+[len(text)]
            return '\n'.join(self.fast.polish(text[l:r].strip()) for l,r in zip(at,at[1:])),dict(stats)
        patches=[]
        for l,r in cuts(w,m,g):
            words,marks,gaps=w[l:r],m[l:r],g[l:r]
            stats['chunks']+=1
            try:
                result=self.propose(words,marks,gaps)
            except (OSError,RuntimeError,ValueError,ort.capi.onnxruntime_pybind11_state.Fail,
                    ort.capi.onnxruntime_pybind11_state.InvalidArgument,
                    ort.capi.onnxruntime_pybind11_state.RuntimeException):
                stats['fallback']+=1
                continue
            if result is None:
                continue
            stats['generated']+=1
            changes,support=result
            def evidence(a,b):
                return max([p for i,j,t,p in changes if not t and (a,b)==(i,j)]
                           +[float(support[a:b,1].mean())])
            turns=list(slot(words,marks,gaps,evidence))
            for a,b in turns:
                patches.append((pos[l+a].start(),pos[l+b].start(),''))
                stats['revision']+=1
            if not changes and not turns:
                for a,b,new in context_patches(words,marks,support,self.terms):
                    patches.append((pos[l+a].start(),pos[l+b-1].end(),new))
                    stats['context']+=1
            for a,b,new,p in changes:
                stats['proposed']+=1
                if any(a<j and b>i for i,j in turns):
                    continue
                if new:
                    if not valid_change(words,marks,a,b,new,p,support,self.terms):
                        continue
                    end=pos[l+b-1].end()
                    stats['replaced']+=1
                else:
                    if b<len(words) and ''.join(words[b:b+b-a])==''.join(words[a:b]) and re.match(
                            '可就|就要|也要|就得|才能|才算|也是|都得', ''.join(words[b+b-a:b+b-a+3])):
                        continue
                    if b>=len(words) or CUE8.search(''.join(words[a:b])):
                        continue
                    if DOUBLE.search(''.join(words[a:min(len(words),b+b-a)])):
                        continue
                    if hesitation(words,marks,gaps,a,b,p,support):
                        stats['hesitation']+=1
                    elif not valid_drop(words,marks,gaps,a,b,p,support):
                        continue
                    end=pos[l+b].start()
                    stats['dropped']+=1
                patches.append((pos[l+a].start(),end,new))
        candidate=text
        for left,right,s in sorted(patches,reverse=True):
            candidate=candidate[:left]+s+candidate[right:]
        if patches and RISK.findall(text)!=RISK.findall(candidate):
            candidate=text
            stats['veto']+=1
        return self.fast.polish(candidate),dict(stats)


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
            pcm=base64.b64decode(item['pcm16'],validate=True) if 'pcm16' in item else None
            s,counts=editor.analyze(item['text'],segments=item.get('segments'),pcm=pcm,reviews=item.get('reviews'))
            result=dict(text=s,stats=counts)
        except (TypeError,ValueError,KeyError,AttributeError):
            result=dict(error='Invalid input')
        print(json.dumps(result),flush=True)


if __name__=='__main__':
    main()
