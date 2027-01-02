"""Locate and propose missing spans using the same encoder as the spelling path."""
from collections import Counter
from difflib import SequenceMatcher
import io,json,re,threading
import numpy as np
from backend16 import Provider,read_asset
from semantic15 import Semantic,LITERAL,PROTECTED
from phonetic13 import HAN,PARTICLES,clean,fixed,forbidden
from engine import NOT
from context12 import safe_change

EXCLUDE=PROTECTED|set('有没无不别非禁止取消否请让应允免未零〇一二三四五六七八九十百千万亿们须莫勿仅更最只太可必需能要')
def permitted(x,y):
    return (safe_change(x,y) and NOT.findall(x)==NOT.findall(y) and not LITERAL.search(y)
            and not forbidden(y))

def gelu(x):
    return x*.5*(1+np.tanh(.79788456*x*(1+.044715*x*x)))

def probabilities(x):
    w=np.exp(x-x.max(-1,keepdims=True))
    return w/w.sum(-1,keepdims=True)

class Recovery(Semantic):
    def __init__(self,root,config,threads,index,backend):
        super().__init__(root,config,threads,index)
        self.provider=Provider(self.root,config,threads,backend)
        self.local=threading.local()

    def load(self):
        if self.model is not None:return self
        with self.lock:
            if self.model is not None:return self
            self.vocab=json.loads(read_asset(self.root,self.config,'characters.json'))
            self.inv={v:k for k,v in self.vocab.items()}
            if set(self.inv)!=set(range(7374)) or self.inv[4]!='[MASK]':
                raise ValueError('Invalid vocabulary')
            with np.load(io.BytesIO(read_asset(self.root,self.config,'recovery.npz')),allow_pickle=False) as f:
                self.params=dict(f)
            self.model=self.provider.load()
        return self

    def linear(self,x,name):
        return x@self.params[name+'.weight'].T+self.params[name+'.bias']

    def hidden(self,rows):
        if not 1<=len(rows)<=8 or any(not 2<=len(r)<=96 or r[0]!=2 or r[-1]!=3 or min(r)<0 or max(r)>=7374 for r in rows):
            raise ValueError('Invalid semantic batch')
        ids=np.zeros((len(rows),max(map(len,rows))),dtype=np.int64)
        for i,r in enumerate(rows):ids[i,:len(r)]=r
        logits,*states=self.load().model.run(ids)
        if logits.shape!=(*ids.shape,len(self.inv)) or not np.isfinite(logits).all():
            raise ValueError('Invalid prediction')
        return logits,states

    def encode(self,text):
        return [2]+[self.vocab.get(c.lower(),1) for c in text]+[3]

    def boundaries(self,states):
        z=gelu(self.linear(np.concatenate(states,-1),'reduction'))
        a,b=z[:-1],z[1:]
        m=gelu(self.linear(np.concatenate([a,b,a*b],-1),'join'))
        return self.linear(m,'intent').ravel(),probabilities(self.linear(m,'width'))

    def predict(self,rows):
        logits,h=self.hidden(rows)
        if len(rows)==1 and getattr(self.local,'collect',None) is not None:
            self.local.collect.append(self.boundaries([s[0] for s in h]))
        return logits[:,1:-1]

    def suggestions(self,text,terms,stats):
        # Reuse unmasked states, including when spelling needs a second pass.
        buf=getattr(self.local,'collect',None)
        before=len(buf) if buf is not None else 0
        yield from super().suggestions(text,terms,stats)
        if buf is not None and len(buf)==before+1:
            buf[-1]=(text,*buf[-1])

    def proposals(self,x,positions,widths,threshold=0.):
        cand=[]
        for i in range(2,len(x)-1):
            if positions[i]<threshold or not HAN.fullmatch(x[i-1:i+1]):continue
            cand.append((float(positions[i]),i,int(widths[i].argmax())+1))
        return sorted(cand,reverse=True)

    def fill(self,x,spans):
        seq=self.encode(x)
        rows=[seq[:i+1]+[4]*n+seq[i+1:] for i,n in spans]
        logits,features=self.hidden(rows)
        indices=tuple(zip(*[(r,i+1+j) for r,(i,n) in enumerate(spans) for j in range(n)]))
        hidden=gelu(self.linear(np.concatenate([s[indices] for s in features],-1),'reduction'))
        raw=logits[indices]
        rebuilt=raw+self.linear(hidden,'rebuild')@self.model.table.T
        return probabilities(raw),probabilities(rebuilt)

    def check(self,x,i,word):
        if (not HAN.fullmatch(word) or set(word)&EXCLUDE or fixed(word)
            or word[0]==x[i-1] or word[-1]==x[i:i+1] or not permitted(x,x[:i]+word+x[i:])):return False
        return True

    def attached(self,x,i,word):
        s=x[:i]+word+x[i:]
        end=i+len(word)
        return max((self.index.words[s[a:b]]+3*(b-a-2)
                    for a in range(max(i-4,0),i+1) for b in range(max(a+2,end),min(len(s),a+5)+1)
                    if (a<i or b>end) and s[a:b] in self.index.words),default=0)

    def predict_gap(self,x,p,w):
        top=self.proposals(x,p,w,1.2)
        if not top or fixed(x) or not 7<=len(x)<=86:return
        score,i,width=top[0]
        raw,recon=self.fill(x,[(i,k) for k in (1,2,3)])
        lo=0
        for k in (1,2,3):
            probs=recon[lo:lo+k]
            ids=probs.argmax(1)
            word=''.join(self.inv[t] for t in ids)
            conf=float(probs.max(1).min())
            before=float(raw[lo:lo+k][np.arange(k),ids].min())
            lo+=k
            if not self.check(x,i,word):continue
            yield dict(i=i,score=score,n=k,width=float(w[i,k-1]),word=word,conf=conf,prior=before,
                       attached=self.attached(x,i,word),strong=not set(word)&PARTICLES)

    def repair(self,text,stats,terms=()):
        # Never use a text-only suggestion to override contradictory evidence.
        if terms or getattr(self.local,'audio',False):
            return super().repair(text,stats,terms)
        self.local.collect=[]
        try:
            result=super().repair(text,stats,terms)
            if len(text)>86 or len(self.local.collect)!=1:return result
            x,p,w=self.local.collect[0]
            if x!=text or (result!=x and len(result)!=len(x)):return result
            # A preceding homophone pass may have changed an anchor. Re-evaluate
            # only its local substitution, preserving punctuation and formatting.
            src=getattr(self.local,'original',None)
            if stats.get('fromReading') and src and len(src)<=len(x) and src!=x[:len(src)]:
                old=src+x[len(src):]
                if (sum(a!=b for a,b in zip(old,x))==1 and permitted(x,old)
                    and not fixed(old) and not LITERAL.search(old) and not forbidden(old)):
                    x=old
                    _,states=self.hidden([self.encode(x)])
                    p,w=self.boundaries([s[0] for s in states])
            for r in self.predict_gap(x,p,w):
                stats['gapCandidates']+=1
                if (r['score']>=2.8 and r['conf']>=.995 and r['prior']>=.82 and r['width']>=.45
                    and r['strong'] and r['attached']>=6):
                    i=r['i']
                    # A highly supported gap outranks a sound-alike change immediately
                    # beside it. Never undo edits elsewhere.
                    if result!=text:
                        if result[:max(0,i-2)]!=x[:max(0,i-2)] or result[i+2:]!=x[i+2:]:continue
                        stats['overrodeSpelling']+=1
                    stats['textRestored']+=1
                    return x[:i]+r['word']+x[i:]
            return result
        finally:self.local.collect=None

    def locate(self,text):
        if (not 7<=len(text)<=86 or LITERAL.search(text) or forbidden(text)
            or fixed(text) or len(clean(text))<6):return 0
        self.load()
        _,states=self.hidden([self.encode(text)])
        p,w=self.boundaries([s[0] for s in states])
        return max((v for v,_,_ in self.proposals(text,p,w,2.7)),default=0)

    @staticmethod
    def align_gaps(x,heard):
        target=clean(heard)
        if (not HAN.fullmatch(target) or len(target)>96 or forbidden(heard)
            or LITERAL.search(heard) or not permitted(x,target)):return set()
        match=SequenceMatcher(None,x,target,autojunk=False)
        result=set()
        if match.ratio()<.72:return result
        for op,i,j,l,r in match.get_opcodes():
            if op!='insert' or i<2 or not 1<=r-l<=3:continue
            tail=i==len(x)
            before=4 if tail else 2
            if i<before or l<before or target[l-before:l]!=x[i-before:i]:continue
            if tail and r!=len(target):continue
            if not tail and (len(x)-i<2 or x[i:i+2]!=target[r:r+2]):continue
            if target.count(target[l-before:r+2])!=1:continue
            result.add((i,target[l:r]))
        return result

    def consistency(self,x,i,word):
        # Condition each character on the remaining proposed characters. This
        # distinguishes multi-glyph words that one joint mask cannot complete.
        seq=self.encode(x[:i]+word+x[i:])
        rows=[]
        for t in range(i+1,i+1+len(word)):
            row=seq.copy()
            row[t]=4
            rows.append(row)
        logits,_=self.hidden(rows)
        positions=np.arange(len(rows))
        tokens=[self.vocab[c] for c in word]
        return float(probabilities(logits[positions,positions+i+1])[positions,tokens].min())

    def restore(self,text,heard,stats):
        if (len(heard)!=2 or not 6<=len(text)<=92 or forbidden(text) or LITERAL.search(text)
            or fixed(text)):return text
        x=clean(text)
        if not 6<=len(x)<=86 or not HAN.fullmatch(x):return text
        common=self.align_gaps(x,heard[0]) & self.align_gaps(x,heard[1])
        if not common:return text
        offsets=[m.start() for m in re.finditer('[一-鿿]',text)]
        self.load()
        # The two views are correlated. A tail needs a word crossing the seam.
        # Do not append a free-standing phrase even when the recognizer agrees.
        for i,word in sorted(common)[:2]:
            tail=i==len(x)
            n=len(word)
            if not self.check(x,i,word) or any(c not in self.vocab for c in word):continue
            pos=offsets[i-1]+1
            if not tail and pos!=offsets[i]:continue
            if text[pos-2:pos]!=x[i-2:i] or (not tail and text[pos:pos+2]!=x[i:i+2]):continue
            attached=self.attached(x,i,word)
            if re.match('先生|女士|经理|主任|医生|老师|同学|教授|律师|总监',x[i:]):continue
            if tail and (attached<5 or not word.strip('的着了呢吗吧啊呀过')):continue
            stats['omissionChecks']+=1
            raw,recon=self.fill(x,[(i,n)])
            idx=np.arange(n),[self.vocab[c] for c in word]
            prob=np.maximum(recon[idx],raw[idx])
            floor=float(prob.min())
            linked=self.consistency(x,i,word) if n>=2 and attached>=5 else 0.
            if tail:
                if n==1 and floor<.05:continue
                if n>=2 and not (floor>=.16 or linked>=.32):continue
            else:
                _,states=self.hidden([self.encode(x)])
                p,w=self.boundaries([s[0] for s in states])
                likelihood=float(p[i])
                if not (linked>=.15 or floor>=.30 or (likelihood>=1 and floor>=.008)
                        or (attached>=5 and floor>=.02) or
                        (likelihood>=2.5 and float(w[i,n-1])>=.22 and floor>=.0001)):continue
            result=text[:pos]+word+text[pos:]
            if not permitted(text,result):continue
            stats['omissionRestored']+=1
            stats['tailRestored' if tail else 'insideRestored']+=1
            stats['recoveredCharacters']+=n
            if n>1:stats['complexRestored']+=1
            return result
        return text
