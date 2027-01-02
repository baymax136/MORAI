"""Speech repair using comparative span scores and anchored multi-mask decoding."""
import math
import re
import numpy as np

from phonetic13 import HAN, PARTICLES, fixed, forbidden
from context12 import CONTRAST
from recovery16 import Recovery as Previous, gelu, probabilities, permitted
from semantic15 import LITERAL, Semantic, reliable, PROTECTED
from audio17 import safe

def changed_region(x, y):
    i = 0
    while i < min(len(x),len(y)) and x[i]==y[i]:
        i += 1
    j,k = len(x),len(y)
    while min(j,k)>i and x[j-1]==y[k-1]:
        j -= 1
        k -= 1
    return i,j,k


class Recovery(Previous):
    def predict(self, rows):
        logits=super().predict(rows)
        if len(rows)==1 and getattr(self.local,'collect',None) is not None:
            self.local.observed = logits[0]
        return logits

    def review_spelling(self, x, stats):
        """Check low-margin same-pronunciation competitors suppressed by copying.

        Only evaluate the strongest two local sites, in one masked batch.
        The candidate has to win with its spelling hidden and with it present.
        No pair table or sentence-specific completion is used.
        """
        scores=self.local.observed
        if len(scores)!=len(x) or len(x)>86 or not HAN.search(x) or forbidden(x):
            return x
        options=[]
        ids=self.encode(x)
        for i,c in enumerate(x):
            if (c in PARTICLES or c in PROTECTED or ids[i+1]<5 or not HAN.fullmatch(c)
                    or fixed(c) or self.index.protected(x,i)):
                continue
            row=scores[i]
            alternatives=np.argpartition(row,-6)[-6:]
            for code in alternatives:
                value=self.inv[code]
                if (value==c or len(value)!=1 or value in PARTICLES
                        or row[ids[i+1]]-row[code]>3.3 or row.max()-row[code]>3.8
                        or not reliable(c,value,x,i,i+1,self.index,())
                        or self.index.distance(c,value)!=0 or not safe(x,i,i+1,value)):
                    continue
                y=x[:i]+value+x[i+1:]
                before=self.index.support(x,i,i+1)
                after=self.index.support(y,i,i+1)
                if after<6 or after<before or not permitted(x,y):
                    continue
                margin=float(row[code]-row[ids[i+1]])
                options.append((margin+min(2,(after-before)*.17),i,int(code),y,before))
        if not options:
            return x
        picks=sorted(options,reverse=True)[:2]
        batch=[]
        for _,i,code,y,_ in picks:
            masked=ids.copy()
            masked[i+1]=4
            batch.extend([masked,self.encode(y)])
        checks=self.predict(batch)
        stats['contrastChecks']+=len(picks)
        winners=[]
        for t,(_,i,code,y,before) in enumerate(picks):
            blind,correct=checks[2*t:2*t+2,i]
            old=ids[i+1]
            if (blind.argmax()!=code or blind[code]-blind[old]<(7 if before else 5)
                    or correct[code]-correct[old]<5 or blind.max()-np.partition(blind,-2)[-2]<1.4):
                continue
            if self.evidence(x,y)>(.977 if before else .93):
                winners.append(y)
        if len(winners)==1:
            stats['semanticEdits']+=1
            stats['contrastEdits']+=1
            return winners[0]
        return x

    def load(self):
        super().load()
        if self.params['reduction.bias'].dtype!=np.float32:
            with self.lock:
                # The shared loader publishes self.model only after reading
                # all arrays. Replace the dictionary in one assignment.
                self.params = {k:v.astype(np.float32) for k,v in self.params.items()}
        return self

    def evidence(self, x, y):
        """Pair preference, not an estimate that an arbitrary sentence is true."""
        if x==y or max(len(x),len(y))>94 or min(len(x),len(y))<5:
            return .5
        i,j,k = changed_region(x,y)
        if max(j,k)-i>8:
            return .5
        self.load()
        if any(c not in self.vocab for c in x[i:j]+y[i:k]):
            return .5
        _,states = self.hidden([self.encode(x),self.encode(y)])
        rows = np.concatenate(states,-1)
        views = []
        for row, text, end in zip(rows,(x,y),(j+1,k+1)):
            a,b = row[i],row[end]
            mid = row[i+1:end].mean(0) if end>i+1 else (a+b)*.5
            outer = (row[max(0,i-1)]+row[min(len(text)+1,end+1)])*.5
            views.append([a,b,mid,outer])
        a,b,inner,outer = gelu(self.linear(np.asarray(views),'project')).transpose(1,0,2)
        span = np.concatenate([a,b,a*b,inner,outer],-1)
        scores = self.linear(gelu(self.linear(span,'nearby')),'utility').ravel()
        return float(probabilities(scores)[1])

    def boundaries(self, states):
        loc, widths = super().boundaries(states)
        # The classifier sees a candidate boundary, not a known hole.
        # The original locator still determines which boundaries to inspect.
        z = gelu(self.linear(np.concatenate(states,-1),'project'))
        a,b = z[:-1],z[1:]
        prior = self.linear(gelu(self.linear(np.concatenate([a,b,a*b],-1),'seam')),'length')
        wide = probabilities(prior)
        self.local.lengths = wide
        return loc, widths

    def restore(self, text, heard, stats):
        # Finish the ASR pass before checking both decodes, PCM energy,
        # digest, and agreement in audio17. No text-only audio restoration.
        return text

    def clear_boundary(self, x, i):
        # An existing multi-character word is evidence against splitting it,
        # even when the proposed longer version is a frequent collocation.
        old = max((self.index.words.get(x[a:b],0)
                   for a in range(max(0,i-4),i)
                   for b in range(i+1,min(len(x),a+5)+1) if b-a>=3),default=0)
        return not old

    def reprise(self,x):
        """Recover a repeated term from this turn only, with two exact anchors.

        A longer version and its shorter form must be disjoint, both anchors
        must be lexical, and there must be only one eligible reading.
        """
        if (not 14<=len(x)<=192 or forbidden(x) or LITERAL.search(x) or CONTRAST.search(x)
                or re.search('简称|缩写|原来|改成|改为|换成|更正|口误|不对|说错|改口|对比|省略',x)):
            return
        seen={}
        for t in range(len(x)-1):
            if HAN.fullmatch(x[t:t+2]):
                seen.setdefault(x[t:t+2],[]).append(t)
        options=set()
        for anchor,spots in seen.items():
            if len(spots)!=2 or set(anchor)<=PARTICLES:
                continue
            for a,b in (spots,spots[::-1]):
                at=a+2
                right=x[at:at+2]
                if len(right)!=2 or not HAN.fullmatch(right) or set(right)<=PARTICLES:
                    continue
                for n in range(2,9):
                    if (a<b+n+4 and b<a+4) or x[b+2+n:b+4+n]!=right:
                        continue
                    word=x[b+2:b+2+n]
                    if (set(word)<=PARTICLES or not self.check(x,at,word)
                            or not safe(x,at,at,word) or not self.clear_boundary(x,at)):
                        continue
                    options.add((at,word))
        if len(options)!=1:
            return
        i,word=options.pop()
        self.load()
        if not all(c in self.vocab for c in word):
            return
        a=max(0,i-34)
        window=x[a:i+34]
        cut=i-a
        y=window[:cut]+word+window[cut:]
        if self.evidence(window,y)<.85:
            return
        _,states=self.hidden([self.encode(window)])
        loc,_=self.boundaries([s[0] for s in states])
        if loc[cut]<.65 and not self.attached(window,cut,word):
            return
        return x[:i]+word+x[i:]

    def refine(self, x, i, n, initial):
        # Keep one highly predictable glyph, then update the remaining masks.
        # This is bounded to two conditioning steps for the entire batch.
        ids=self.encode(x)
        row=ids[:i+1]+[4]*n+ids[i+1:]
        confidence=initial.max(1)
        if confidence.max()<.8:
            return
        current=initial
        for _ in range(2):
            pos=max((k for k in range(n) if row[i+1+k]==4),key=lambda k:current[k].max())
            token=int(current[pos].argmax())
            if token<5 or current[pos,token]<.65:
                return
            row[i+1+pos]=token
            logits,_=self.hidden([row])
            current=probabilities(logits[0,i+1:i+1+n])
        probs=np.where(np.array(row[i+1:i+1+n])==4,current.max(1),1.)
        if probs.min()<.80:
            return
        return ''.join(self.inv[int(current[k].argmax()) if t==4 else t]
                       for k,t in enumerate(row[i+1:i+1+n]))

    def predict_gap(self, x, p, w):
        if not 7<=len(x)<=86 or forbidden(x) or LITERAL.search(x):
            return
        options = self.proposals(x,p,w,1.65)
        if not options:
            return
        loc,i,_ = options[0]
        if not self.clear_boundary(x,i) or fixed(x[max(0,i-2):i+2]):
            return
        lengths = self.local.lengths[i]
        if lengths[0]>.70:
            return
        sizes = [1,2,3,4,5]
        raw,corrected = self.fill(x,[(i,n) for n in sizes])
        start = 0
        ranked = []
        unresolved = []
        for n in sizes:
            a,b = raw[start:start+n],corrected[start:start+n]
            start += n
            ids = b.argmax(1)
            word = ''.join(self.inv[t] for t in ids)
            if (n>=3 and loc>3 and lengths[n]>.09 and b.max()>.92
                    and b.max(1).min()<.65 and not fixed(x)):
                unresolved.append((float(lengths[n]),n,b,a))
            if (len(word)!=n or len(set(word))!=n or not self.check(x,i,word)
                    or not safe(x,i,i,word) or set(word)<=PARTICLES):
                continue
            support = self.attached(x,i,word)
            left = self.attached(x,i,word[:1])
            full = x[:i]+word+x[i:]
            right = max((self.index.words.get(full[i+n-1:v],0)
                         for v in range(i+n+1,min(len(full),i+n+4)+1)),default=0)
            linked = support>=5 or (n>=3 and left>=5 and right>=5)
            if not linked:
                continue
            conf = float(b.max(1).min())
            blind = float(a[np.arange(n),ids].min())
            pooled = float(np.exp(np.log(b.max(1).clip(1e-12)).mean()))
            mass = float(lengths[n])
            if n<=3:
                mass = .6*float(w[i,n-1])+.4*mass
            if n==1:
                if loc<2.2 or conf<.985 or blind<.62 or mass<.29:
                    continue
            elif (loc<1.85 or pooled<.64 or conf<.16 or blind<.012 or mass<.042):
                continue
            score = math.log(max(.0001,mass))+math.log(pooled)+min(1,support/16)
            if support>=5 and n>1 and conf>.96:
                score += .38
            ranked.append((score,word,conf,blind,mass,support,full))
        if not ranked and unresolved:
            mass,n,b,a=max(unresolved,key=lambda r:r[0])
            word=self.refine(x,i,n,b)
            if (word and len(word)==n and len(set(word))==n and self.check(x,i,word)
                    and safe(x,i,i,word) and self.attached(x,i,word)>=7):
                ids=[self.vocab[c] for c in word]
                baseline=a[np.arange(n),ids]
                if baseline.min()>.0001 and np.exp(np.log(baseline).mean())>.095:
                    ranked.append((0.,word,.8,float(baseline.min()),mass,7,x[:i]+word+x[i:]))
        ranked.sort(reverse=True)
        if not ranked or (len(ranked)>1 and ranked[0][0]-ranked[1][0]<.45):
            return
        _,word,conf,blind,mass,support,full = ranked[0]
        gain = self.evidence(x,full)
        if gain<.80:
            return
        if len(word)>1 and self.consistency(x,i,word)<.76:
            return
        yield dict(i=i,score=loc,n=len(word),word=word,width=mass,conf=conf,prior=blind,
                   attached=support,strong=True,gain=gain)

    def repair(self,text,stats,terms=()):
        # Call the underlying spelling pass once. Keep its original logits
        # to locate gaps. Never insert where a protected term or audio exists.
        if terms or getattr(self.local,'audio',False):
            return Semantic.repair(self,text,stats,terms)
        repeated=self.reprise(text)
        if repeated:
            stats.update(textRestored=1,textMulti=1,textCharacters=len(repeated)-len(text),copiedSpan=1)
            return repeated
        if not 7<=len(text)<=86:
            return Semantic.repair(self,text,stats,terms)
        self.local.collect=[]
        self.local.observed=None
        try:
            result = Semantic.repair(self,text,stats,terms)
            if len(self.local.collect)!=1 or len(self.local.collect[0])!=3:
                return result
            x,p,w = self.local.collect[0]
            if x!=text or len(result)!=len(x):
                return result
            src = getattr(self.local,'original',None)
            if stats.get('fromReading') and src and len(src)<=len(x) and src!=x[:len(src)]:
                old = src+x[len(src):]
                if sum(a!=b for a,b in zip(old,x))==1 and permitted(x,old) and not fixed(old):
                    x = old
                    _,states = self.hidden([self.encode(x)])
                    p,w = self.boundaries([s[0] for s in states])
            for candidate in self.predict_gap(x,p,w):
                stats['gapCandidates'] += 1
                i = candidate['i']
                if (result[:max(0,i-2)]!=x[:max(0,i-2)] or result[i+2:]!=x[i+2:]):
                    continue
                stats['textRestored'] += 1
                stats['textMulti'] += int(candidate['n']>=2)
                stats['textCharacters'] += candidate['n']
                return x[:i]+candidate['word']+x[i:]
            if (result==text and x==text and self.local.observed is not None
                    and not stats.get('fromReading') and not stats.get('semanticVeto')):
                return self.review_spelling(x,stats)
            return result
        finally:
            self.local.collect = None
            self.local.observed = None
            self.local.lengths = None

