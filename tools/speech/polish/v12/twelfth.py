"""MORAI-Polish 1.2. Match candidate vocabulary to the fixed-size pointer generator."""
import argparse
import base64
from collections import Counter
import json
from pathlib import Path
import re
import sys
import threading
import onnxruntime as ort
from eleventh import Editor as Previous, FastEditor, digest, interrupted, cuts, REPEAT, LITERAL_CONTEXT, LITERAL
from prompt12 import lexical_query
from eighth import positions
from codec import split
from context12 import verify_slots, safe_change, must_keep, wrong_sense, WORDS, QUOTE
from lexicon12 import ACTION


class Editor(Previous):
    edition='1.2'

    def __init__(self,folder,threads=4):
        self.folder=Path(folder)
        cfg=self.config=json.loads((self.folder/'generator.json').read_text('utf8'))
        if cfg.get('version')!=self.edition:
            raise ValueError('Expected MORAI-Polish 1.2')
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

    def propose(self,w,m,g):
        result=super().propose(w,m,g)
        if result is None:
            return None
        # Reserve the two-symbol action for lexical decisions in the second pass.
        changes,probs=result
        return [v for v in changes if v[2]!=ACTION],probs

    def reconstruct(self,text,stats):
        if not WORDS.search(text):
            return text
        positions_in_text=positions(text)
        w,m=split(text)
        if len(w)!=len(positions_in_text):
            return text
        patches=[]
        for l,r in cuts(w,m,[None]*len(w)):
            ww,mm=w[l:r],m[l:r]
            if not WORDS.search(''.join(ww)):
                continue
            def judge(ws,ms,idx,e):
                return self.warm().propose(lexical_query(ws,ms,idx,e,self.fast.vocab))
            try:
                decisions=list(verify_slots(ww,mm,judge,stats))
            except (ValueError,RuntimeError,OSError,ort.capi.onnxruntime_pybind11_state.Fail,
                    ort.capi.onnxruntime_pybind11_state.InvalidArgument,ort.capi.onnxruntime_pybind11_state.RuntimeException):
                stats['fallback']+=1
                return text
            for a,b,target in decisions:
                start,end=positions_in_text[l+a].start(),positions_in_text[l+b-1].end()
                if text[start:end]!=''.join(ww[a:b]):
                    continue
                patches.append((start,end,target))
        out=text
        for a,b,target in reversed(patches):
            out=out[:a]+target+out[b:]
        if not safe_change(text,out):
            stats['veto']+=1
            return text
        for a,b,target in patches:
            stats['restored' if b-a!=len(target) else 'spelling']+=1
        return out

    def analyze(self,text,*,segments=None,pcm=None,reviews=None):
        if QUOTE.search(text) or (re.search(r'(?:选|是|用).{1,14}还是.{1,16}(?:[？?]|听清|确定|知道)',text) and
                                  not re.search('不对|口误|说错',text)):
            return text,{'protected':1}
        out,meta=super().analyze(text,segments=segments,pcm=pcm,reviews=reviews)
        if meta.get('literal') or meta.get('protected') or meta.get('fallback') or not text.strip():
            return out,meta
        counts=Counter(meta)
        if must_keep(text,out,clipped=bool(pcm is not None and counts.get('joined'))) or wrong_sense(text,out):
            counts['keptIntent']+=1
            out=text
        # Parent recurses around protected turns. Do not rejoin or process them twice.
        if counts.get('keptTurns') or counts.get('separate') or counts.get('badTiming'):
            return out,dict(counts)
        return self.reconstruct(out,counts),dict(counts)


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
