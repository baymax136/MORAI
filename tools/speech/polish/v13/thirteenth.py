"""MORAI-Polish 1.3. Short, verifiable edits only. Original draft is always available."""
import argparse,base64,json,re,sys
from collections import Counter
from pathlib import Path
import onnxruntime as ort

from twelfth import Editor as Parent, digest, interrupted,LITERAL, LITERAL_CONTEXT,REPEAT
from phonetic13 import read_index,term_map,evidence
from cadence import align
from context12 import safe_change
from prompt13 import prompt,seam_prompt,supported
from lexicon12 import ACTION
from seams13 import changes

FAIL=(RuntimeError,OSError,ValueError,ort.capi.onnxruntime_pybind11_state.Fail,
      ort.capi.onnxruntime_pybind11_state.InvalidArgument,ort.capi.onnxruntime_pybind11_state.RuntimeException)

def assemble(text,rows,replacements):
    """Only edit whole segments that can be located literally and in order."""
    result=[]
    cursor=0
    for i,row in enumerate(rows):
        raw=row['text']
        pos=text.find(raw,cursor)
        if pos<0 or text[cursor:pos].strip():
            return None
        if replacements.get(i,raw):
            if result:result.append(text[cursor:pos])
            result.append(replacements.get(i,raw))
        cursor=pos+len(raw)
    if text[cursor:].strip():return None
    return ''.join(result)+text[cursor:]

def overlay(draft,parts,proposals,stats):
    """Keep the domain editor's output. Patch only an intact, uniquely located segment.
    Normalise punctuation for the location check, preserving the output's formatting.
    """
    if not proposals:return draft
    indices=[m.start() for m in re.finditer('[一-鿿a-zA-Z0-9]',draft)]
    surface=''.join(draft[p] for p in indices)
    result=list(draft)
    blocked=set()
    used=set()
    for n,changed in proposals.items():
        src=parts[n]['text']
        pos=[m.start() for m in re.finditer('[一-鿿a-zA-Z0-9]',src)]
        query=''.join(src[p] for p in pos)
        start=surface.find(query)
        # Reject even an overlapping duplicate. The whole segment is the anchor,
        # so no phone correction can replace an earlier ASR or technical correction.
        if (not query or len(src)!=len(changed) or start<0 or start!=surface.rfind(query)
                or any(p in used for p in range(start,start+len(query)))):
            blocked.add(n)
            continue
        for k,p in enumerate(pos):
            if src[p]!=changed[p]:
                result[indices[start+k]]=changed[p]
        used.update(range(start,start+len(query)))
    proposed=''.join(result)
    if not safe_change(draft,proposed):
        stats['conflictSkipped']+=len(proposals)
        return draft
    if blocked:stats['conflictSkipped']+=len(blocked)
    stats['patchedSegments']+=len(proposals)-len(blocked)
    return proposed


class Editor(Parent):
    edition='1.3'

    def __init__(self,folder,threads=4):
        super().__init__(folder,threads)
        self.index=read_index(self.folder/'readings.gz',self.config['files']['readings.gz'])

    def confidence(self,x,n):
        changes,support=self.warm().propose(x)
        vote=max([q for a,b,t,q in changes if (a,b,t)==(0,n,ACTION)]+[0.])
        return min(float(vote),float(support[:n,2].mean()))

    def analyze(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        def previous():
            return super(Editor,self).analyze(text,segments=segments,pcm=pcm,reviews=reviews)
        if not text.strip() or LITERAL.search(text) or REPEAT.search(text) or LITERAL_CONTEXT.search(text):
            return previous()
        # Repeated placeholders, and an object becoming the subject of a new clause.
        if re.search(r'什么什么|(?:问|帮|给|告诉|请教|拜托|看见)(他们|她们|我们|你们)[，。 ]*\1(?:想|要|都|打算|也|就|会|正在)',text):
            return text,dict(protected=1)
        # Preserve 1.2 handling on mismatched or approximate time axes.
        if segments:
            try:
                align(text,segments,pcm)
            except (ValueError,TypeError,IndexError,KeyError,BufferError,OverflowError,AttributeError):
                return previous()
            if not isinstance(segments,(list,tuple)) or len(segments)>160 or assemble(text,segments,{}) is None:
                return previous()
        counters=Counter()
        def word(x,y,s,tag):
            if self.config['stage']=='context':
                tag=supported(tag,x,y,self.index.words)
            return self.confidence(prompt(x,y,s,tag,self.fast.vocab),len(x))
        def turn(x,y,gap):
            return self.confidence(seam_prompt(x,y,gap,self.fast.vocab),len(x))
        try:
            vocab=term_map(self.index,terms,text)
            if segments:
                variants=evidence(segments,pcm,reviews,counters)
                edits=changes(segments,turn,counters)
                protected=set()
                for i in range(len(segments)-1):
                    if i in edits or i+1 in edits:continue
                    x=segments[i]['text'].rstrip('。，,.!?？！ ')
                    y=segments[i+1]['text']
                    if len(x)>=2 and y.startswith(x) and y[len(x):].startswith(
                            ('旁边','隔壁','附近','才','的','就','以后','之后','并不','只能','所在')):
                        protected.add(i)
                if protected and len(segments)==2 and not any(v.get('text','').endswith(('在','的','把','给')) for v in segments):
                    return text,dict(protected=1,keptTurns=1)
                proposals={}
                for i,r in enumerate(segments):
                    if i not in edits and i not in protected:
                        v=self.index.patch(r['text'],variants.get(i,()),vocab,word,counters)
                        if v!=r['text']:proposals[i]=v
                if edits:
                    updated=assemble(text,segments,edits)
                    parts=[dict(r,text=edits.get(i,r['text'])) for i,r in enumerate(segments) if edits.get(i,r['text'])]
                    if updated and parts:
                        # A revised interval invalidates joint ASR tokens. Never re-use their offsets.
                        out,stats=super().analyze(updated,segments=parts,pcm=pcm)
                    else:return previous()
                else:
                    out,stats=previous()
                if not any(stats.get(k) for k in ('fallback','literal','protected','badTiming','veto')):
                    out=overlay(out,segments,proposals,counters)
            else:
                out,stats=previous()
                if not any(stats.get(k) for k in ('fallback','literal','protected','badTiming','veto')):
                    out=self.index.patch(out,(),vocab,word,counters)
        except FAIL:
            out,stats=previous()
            stats['proposalFallback']=1
            return out,stats
        counters['generated']+=counters['phoneChecks']+counters['seamChecks']
        counters.update(stats)
        return out,dict(counters)

    def polish(self,text,*,segments=None,pcm=None,reviews=None,terms=None):
        return self.analyze(text,segments=segments,pcm=pcm,reviews=reviews,terms=terms)[0]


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
            s,counts=editor.analyze(item['text'],segments=item.get('segments'),pcm=pcm,reviews=item.get('reviews'),terms=item.get('terms'))
            result=dict(text=s,stats=counts)
        except (TypeError,ValueError,KeyError,AttributeError):
            result=dict(error='Invalid input')
        print(json.dumps(result),flush=True)


if __name__=='__main__':
    main()
