"""Historical proposal generator for the pre-registered stage comparison only. Not shipped in the inference path."""
from semantic15 import Semantic as Deployed,reliable,HAN,channels
class Semantic(Deployed):
    def suggestions(self,text,terms,stats):
        self.load()
        seq=[2]+[self.vocab.get(c.lower(),1) for c in text]+[3]
        logits=self.predict([seq])[0]
        stats['semanticWindows']+=1
        spans=[]
        # Each proposed character is predicted directly from the entire window.
        # Missing dictionary entries must not prevent an unseen compound.
        for i,code in enumerate(logits.argmax(-1)):
            a=text[i]
            b=self.inv[code]
            if a==b or seq[i+1]<5 or len(b)!=1 or not HAN.fullmatch(a+b):continue
            if self.index.distance(a,b)>1:continue
            delta=float(logits[i,code]-logits[i,seq[i+1]])
            if spans and spans[-1][1]==i:
                l,_,out,d=spans.pop()
                spans.append((l,i+1,out+b,d+[delta]))
            else:spans.append((i,i+1,b,[delta]))
        options=[]
        views=[]
        for i,j,b,margins in spans:
            a=text[i:j]
            if len(a)>3 or sum(margins)<1.4 or not reliable(a,b,text,i,j,self.index,terms):continue
            # Hide the whole proposed change. The rerun cannot copy the ASR confusion.
            masked=seq.copy()
            masked[i+1:j+1]=[4]*(j-i)
            corrected=seq.copy()
            corrected[i+1:j+1]=[self.vocab[c] for c in b]
            options.append((i,j,b,margins))
            views.extend([masked,corrected])
            if len(options)==4:break
        if not views:return
        scores=self.predict(views)
        stats['semanticChecks']+=len(options)
        for n,(i,j,b,margins) in enumerate(options):
            masked,correct=scores[2*n:2*n+2]
            left,right=views[2*n+1],seq
            hidden=[];restored=[];gap=[]
            for t in range(i,j):
                x,y=right[t+1],left[t+1]
                hidden.append(float(masked[t,y]-masked[t,x]))
                gap.append(float(masked[t].max()-masked[t,y]))
                restored.append(float(correct[t,y]-correct[t,x]))
            # For competing homophones require evidence in three views.
            # A high score for a frequent word alone is not sufficient.
            sound=max(channels(self.index,text[i:j],b))
            yield i,j,b,(min(margins),sum(margins)/len(b),min(hidden),sum(hidden)/len(b),
                         min(restored),max(gap),sound)
