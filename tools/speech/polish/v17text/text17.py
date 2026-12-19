"""MORAI-Polish 1.7 text-only revision. Same parameter count, no extra model."""
import argparse,json,re,sys
from pathlib import Path

from seventeenth import Editor as Base
from recovery17 import Recovery as Previous,changed_region
from phonetic13 import clean, HAN
from audio17 import SKIP
from engine import NOT
from context12 import MODAL, safe_change
import span_text
import sound_text

FILL=re.compile(r'比如|如说|而且|那么|原来|就是|真的|基本|知道|或者|因为|所以|然后|还有|实际|当然|其实|反正|一般|一下|例如|特别')
COMPARISON=re.compile(r'(?:比较|更|很|非常|挺|最|蛮|特别|太)[一-鿿]$')


def extra_ok(x,i,word,index):
    if (FILL.search(word) or span_text.SPECIFIC.search(word) or not word or
            span_text.REPETITIVE.search(x[:i]+word+x[i:]) or
            any(index.distance(a,b)==0 for a,b in ((x[i-1],word[0]),(x[i:i+1],word[-1])))):
        return False
    if COMPARISON.search(x[:i]) and x[i:i+1] in '这那他我你她它个些的':
        return False
    if ((x[i:i+1] and x[:i].count(x[i])>=2) or
            (x[:i].count(x[i-1])>=3 and x[i-1] not in '着在了')):
        return False
    return True


class Recovery(Previous):
    def reprise(self,x):
        result=super().reprise(x)
        if result or not 14<=len(x)<=86 or not span_text.eligible(x) or span_text.DANGEROUS.search(x):
            return result
        # At least five original characters must match across both ends.
        # One side may have lost all but its last character. Never expand a
        # competing abbreviation, a protected value or a second possible hit.
        if re.search('简称|全称|简称为|缩写|缩短|省略|代称|代指|之前|改|不同|区别|还叫|另一个|对比',x):
            return
        options={}
        for a,b in ((1,4),(4,1),(2,3),(3,2)):
            for i in range(a,len(x)-b+1):
                before=x[i-a:i]
                after=x[i:i+b]
                if not HAN.fullmatch(before+after) or not self.clear_boundary(x,i):
                    continue
                j=x.find(before,0,i-a)
                while j>=0:
                    for n in range(2,9):
                        stop=j+a+n
                        if stop+b>i-a or x[stop:stop+b]!=after:
                            continue
                        w=x[j+a:stop]
                        if not span_text.allowed(x,i,w) or not extra_ok(x,i,w,self.index):
                            continue
                        if self.index.words.get(x[i-1:i+1],0)>4:
                            continue
                        options[x[:i]+w+x[i:]]=(i,w)
                    j=x.find(before,j+1,i-a)
        if len(options)==1:
            y,(i,word)=next(iter(options.items()))
            self.load()
            _,states=self.hidden([self.encode(x)])
            loc,_=self.boundaries([t[0] for t in states])
            if loc[i]>1.5 and self.evidence(x,y)>.936:
                return y

    def predict_gap(self,x,p,w):
        prior=self.local.lengths
        if (not span_text.eligible(x) or span_text.DANGEROUS.search(x)
                or getattr(self.local,'audio',False)):
            return
        # Retain the short path except when independent evidence points to
        # a longer word spanning both edges of the break.
        for row in super().predict_gap(x,p,w):
            if extra_ok(x,row['i'],row['word'],self.index):
                if row['n']==2 and prior is not None:
                    longer=span_text.recover(self,x,p,prior)
                    if (longer and longer['i']==row['i'] and longer['n']>2 and
                            longer['word'][0]+longer['word'][-1]==row['word']
                            and extra_ok(x,row['i'],longer['word'],self.index)):
                        yield longer
                        return
                yield row
                return
        if prior is None:
            return
        row=span_text.recover(self,x,p,prior)
        if row and extra_ok(x,row['i'],row['word'],self.index):
            yield row

    def review_spelling(self,x,stats):
        first=self.local.observed
        legacy=super().review_spelling(x,stats)
        if legacy!=x or first is None:
            return legacy
        out=sound_text.check(self,x,first)
        if out!=x:
            stats['contrastRestored']+=1
            stats['semanticEdits']+=1
        return out


class Editor(Base):
    edition='1.7'

    def __init__(self,folder,threads=4,backend='auto',*,faithful=True):
        super().__init__(folder,threads,backend,faithful=faithful)
        if self.config.get('variant')!='1.7-text':
            raise ValueError('Expected MORAI-Polish 1.7 text weights')
        self.semantic=Recovery(self.folder,self.config,self.threads,self.index,backend)

    def preserve(self,text,out,trace,terms):
        result=super().preserve(text,out,trace,terms)
        if (not terms and trace.get('unconfirmedReading') and result==text and
                not any(trace.get(k) for k in SKIP) and span_text.eligible(text)
                and not getattr(self.semantic.local,'audio',False)):
            # Reconsider a hole on the original text when a guessed spelling
            # damaged one of its anchors and was subsequently rejected.
            m=self.semantic.load()
            _,states=m.hidden([m.encode(text)])
            p,_=m.boundaries([s[0] for s in states])
            row=span_text.recover(m,text,p,m.local.lengths)
            if row and row['n']>=2 and extra_ok(text,row['i'],row['word'],self.index):
                i=row['i']
                trace.update(textRestored=1,textMulti=1,textCharacters=row['n'],originalAnchors=1)
                return text[:i]+row['word']+text[i:]
        if result==text or trace.get('streamRecovered') or trace.get('voiceRevision'):
            return result
        x,y=clean(text),clean(result)
        if x==y:
            return result
        if (not safe_change(text,result) or any(rx.findall(text)!=rx.findall(result) for rx in (MODAL,NOT))):
            trace['keepMeaning']=1
            return text
        if len(x)==len(y) and (trace.get('semanticEdits') or trace.get('spelling')):
            i,j,k=changed_region(x,y)
            # A prefix match must not destroy an intact longer suffix.
            if j==k==i+1 and any(x[i:end] in self.index.words and y[i:end] not in self.index.words
                                 for end in range(i+3,min(i+5,len(x))+1)):
                trace['keepCompound']=1
                return text
            # An attested homophone inside another common word can be
            # intentional. Require a substantial independent mask margin.
            if (j==k==i+1 and self.index.support(x,i,j)>=8 and self.index.support(y,i,j)>=8
                    and 7<=len(x)<=86 and HAN.fullmatch(x+y) and self.index.distance(x[i],y[i])==0):
                m=self.semantic.load()
                if x[i] in m.vocab and y[i] in m.vocab:
                    seq=m.encode(x)
                    seq[i+1]=4
                    logits=m.predict([seq])[0,i]
                    if logits[m.vocab[y[i]]]-logits[m.vocab[x[i]]]<7.8:
                        trace['keepReading']=1
                        return text
        return result


def main():
    arg=argparse.ArgumentParser(description=__doc__)
    arg.add_argument('--model',type=Path,default=Path(__file__).resolve().parent)
    arg.add_argument('--backend',choices=['auto','cpu','cuda'],default='auto')
    arg.add_argument('--threads',type=int,default=4)
    arg.add_argument('--jsonl',action='store_true')
    mode=arg.add_mutually_exclusive_group()
    mode.add_argument('--explicit',action='store_true')
    mode.add_argument('--tidy',action='store_true')
    args=arg.parse_args()
    model=Editor(args.model,args.threads,args.backend,faithful=not args.tidy)
    from spoken17 import revise
    def edit(text,terms=None):
        if not isinstance(text,str) or terms is not None and not isinstance(terms,list):
            raise ValueError('Expected text and optional list of terms')
        if args.explicit and not terms:
            return revise(model,text)
        return model.analyze(text,terms=terms)
    if not args.jsonl:
        result=edit(sys.stdin.buffer.read().decode('utf8').strip())[0]
        sys.stdout.buffer.write((result+'\n').encode('utf8'))
        return
    for raw in sys.stdin.buffer:
        try:
            request=json.loads(raw)
            if not isinstance(request,dict) or set(request)-{'text','terms'}:
                raise ValueError('This endpoint accepts only text and terms')
            output,stats=edit(request['text'],request.get('terms'))
            value=dict(text=output,stats=stats)
        except (KeyError,ValueError,TypeError):
            value=dict(error='Invalid text request')
        print(json.dumps(value),flush=True)


if __name__=='__main__':
    main()
