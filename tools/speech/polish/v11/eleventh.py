"""MORAI-Polish 1.1. Uses the frozen 0.7 generator interface and the same fast path."""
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
from seams import barriers
from revision11 import CUE11 as EDIT, revisions, chain
from roles11 import NEAR, proposals11
from restart import listen, proposals, redup
from decision import protect, fuzzy, local_repairs, grammatical
from eighth import positions, guarded, context_patches
from turns import CUE8, DOUBLE, hesitation


class Editor(Previous):
    edition='1.1'
    def __init__(self,folder,threads=4):
        self.folder=Path(folder)
        cfg=self.config=json.loads((self.folder/'generator.json').read_text('utf8'))
        if cfg.get('version')!='1.1':
            raise ValueError('Expected MORAI-Polish 1.1')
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
        if super().trigger(w,m,g) or EDIT.search(''.join(w)):
            return True
        s=''.join(w)
        if len(w)<4 or REPEAT.search(s):
            return False
        return bool(NEAR.search(s) or CUE8.search(s) or '呃' in s or any(x==y and re.fullmatch('[一-鿿]',x) for x,y in zip(w,w[1:])))

    def polish(self,text,*,segments=None,pcm=None,reviews=None):
        return self.analyze(text,segments=segments,pcm=pcm,reviews=reviews)[0]

    def finish(self,text):
        # The independent fast model may still collapse an intentional ABAB verb.
        out=self.fast.polish(text)
        if out!=text:
            w,m=split(text)
            runs={''.join(w[i:i+4]) for i in range(len(w)-3) if redup(w,m,i,i+2)}
            if runs:
                cleaned=''.join(split(out)[0])
                if any(cleaned.count(run)<text.count(run) for run in runs):
                    return text
        return out

    def analyze(self,text,*,segments=None,pcm=None,reviews=None):
        stats=Counter()
        if not text.strip() or LITERAL.search(text):
            return text,dict(literal=1)
        # A temporal clause can be a clipped restart. Only the original audio
        # can clear this exception, and protection is checked again after joining.
        timed_clause=segments and pcm is not None and '的时候' in text
        guarded_text=re.sub(r"((?:不对|说错了|口误|[啊哦噢]不)[，,。 ]*)还是",r"\1",text) if len(list(EDIT.finditer(text)))>=2 else text
        if ((protect(text) and not timed_clause) or guarded(guarded_text) or REPEAT.search(text)
                or LITERAL_CONTEXT.search(text)):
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
        timed=segments and not stats['badTiming'] and len(segments)>1
        if timed:
            locks=list(barriers(segments,pcm))
            if locks:
                # Also isolate each protected turn from the final fast-path cleaner.
                out=[]
                begin=at=0
                rows=reviews.get('rows') if isinstance(reviews,dict) else None
                stats=Counter(keptTurns=len(locks))
                for end,last in locks+[(len(segments),len(w))]:
                    right=pos[last].start() if last<len(w) else len(text)
                    part=text[at:right]
                    local=[dict(r,i=r['i']-begin) for r in rows[:12]
                           if isinstance(r,dict) and type(r.get('i'))==int and begin<=r['i']<end-1
                          ] if isinstance(rows,list) else []
                    result,sub=self.analyze(part.rstrip(),segments=segments[begin:end],pcm=pcm,
                                            reviews={'rows':local} if local else None)
                    out.extend([result,part[len(part.rstrip()):]])
                    stats.update(sub)
                    begin,at=end,right
                return ''.join(out),dict(stats)
        if timed and pcm is not None:
            # Optional ASR evidence supplements the earlier exact clipped-prefix path.
            extra=listen(segments,pcm,reviews,stats) if reviews else []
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
                    return self.finish(text),dict(fallback=1)
        if protect(text):
            stats['protected']=1
            return text,dict(stats)
        boundaries=[j for j,ms in enumerate(g) if j and ms is not None and ms>=3500
                    and any(w[j-k:j]==w[j:j+k] for k in range(2,min(18,j,len(w)-j)+1))]
        if boundaries:
            stats['separate']=len(boundaries)
            at=[0]+[pos[j].start() for j in boundaries]+[len(text)]
            return '\n'.join(self.finish(text[l:r].strip()) for l,r in zip(at,at[1:])),dict(stats)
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
            turns=list(revisions(words,marks,gaps,evidence))
            if turns and len(list(EDIT.finditer(''.join(words))))>=2:
                stats['series']+=1
            for a,b in turns:
                patches.append((pos[l+a].start(),pos[l+b].start(),''))
                stats['revision']+=1
            # Pick longer, corroborated spans first. Never edit an interval twice.
            reserves=turns[:]
            extras=list(proposals11(words,marks,gaps,changes,support))
            extras.extend(proposals(words,marks,gaps,changes,evidence,support))
            extras.extend(local_repairs(words,marks,gaps,support,changes))
            for a,b,reason in sorted(extras,key=lambda t:(t[0]-t[1],t[0])):
                if redup(words,marks,a,b) or any(a<j and b>i for i,j in reserves):
                    continue
                if any(not new and i<=a and j>=b and (i<a or j>b) and j<len(words) and
                       not CUE8.search(''.join(words[i:j])) and
                       (valid_drop(words,marks,gaps,i,j,p,support) or
                        hesitation(words,marks,gaps,i,j,p,support)) for i,j,new,p in changes):
                    continue
                if CUE8.search(''.join(words[max(a-1,0):b+2])):
                    continue
                patches.append((pos[l+a].start(),pos[l+b].start(),''))
                reserves.append((a,b))
                stats[reason]+=1
                stats['dropped']+=1
            if not changes and not reserves:
                for a,b,new in context_patches(words,marks,support,self.terms):
                    patches.append((pos[l+a].start(),pos[l+b-1].end(),new))
                    stats['context']+=1
            for a,b,new,p in changes:
                stats['proposed']+=1
                if any(a<j and b>i for i,j in reserves):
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
                    if b>=len(words) or redup(words,marks,a,b) or grammatical(words,a,b) or CUE8.search(''.join(words[a:b])):
                        continue
                    if DOUBLE.search(''.join(words[a:min(len(words),b+b-a)])):
                        continue
                    if hesitation(words,marks,gaps,a,b,p,support):
                        stats['hesitation']+=1
                    elif fuzzy(words,marks,gaps,a,b,p,support):
                        stats['fuzzy']+=1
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
        return self.finish(candidate),dict(stats)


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
