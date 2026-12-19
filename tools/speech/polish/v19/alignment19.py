"""Align an intact, time-stamped CTC path to Mandarin and switched words.

Inference only. No references, sampling indexes or recognition caches enter here.
"""
from dataclasses import dataclass
from functools import lru_cache
import re
import numpy as np

WORD=re.compile(r"[一-鿿]|[A-Za-z]+(?:['’-][A-Za-z]+)*|\d+")
LATIN=411
NUMBERS="零一二三四五六七八九"
LATIN_RUN=re.compile('[A-Za-z]')
PERCENT=re.compile(r'\d+(?:\.\d+)?[%％]')


@dataclass(frozen=True)
class Unit:
    value:str
    start:int
    end:int
    phone:int
    alternatives:tuple
    number:bool=False


class Alphabet:
    def __init__(self,index):
        self.index=index
        self.names=['_']+sorted({v[0] for v in index.p.values()})+['EN']
        assert len(self.names)==412
        self.codes={p:i for i,p in enumerate(self.names)}
        self.mapping={c:tuple(dict.fromkeys(self.codes[z] for z in p if z in self.codes))
                      for c,p in index.p.items()}

    def phones(self,text):
        return tuple(v.phone for v in self.split(text))

    def split(self,text):
        out=[]
        for m in WORD.finditer(text):
            z=m[0]
            if z.isdecimal():
                for i,c in enumerate(z[:96]):
                    v=self.mapping[NUMBERS[int(c)]]
                    out.append(Unit(c,m.start()+i,m.start()+i+1,v[0],v,True))
                continue
            if z.isascii():
                p=(LATIN,)
            else:
                p=self.mapping.get(z,(-1,))
            out.append(Unit(z,*m.span(),p[0],p))
        return out


@dataclass(frozen=True)
class Event:
    phone:int
    frame:int
    probability:float


@dataclass(frozen=True)
class Hole:
    # Half-open ranges in the draft and the greedy CTC path; matching units on either side.
    a:int
    b:int
    u:int
    v:int
    before:int
    after:int

    @property
    def missing(self):
        return self.v-self.u-(self.b-self.a)


def align(units,events):
    """Weighted unit edit distance. Permit heteronyms and runs of foreign words."""
    n,m=len(units),len(events)
    last=[0.]
    for ev in events:
        last.append(last[-1]+(.55 if ev.phone==LATIN else .78+.4*ev.probability))
    moves=[bytearray([2]*len(last))]
    for x in units:
        skip=.6 if x.phone==LATIN else 1.1
        row=[last[0]+skip]
        op=bytearray([1])
        for j,e in enumerate(events,1):
            match=e.phone in x.alternatives
            delta=(0. if e.phone==x.phone else .2) if match else (
                1.36 if e.phone==LATIN or x.phone==LATIN else 1.23)
            sub=last[j-1]+delta
            rm=last[j]+skip
            add=row[-1]+(.55 if e.phone==LATIN else .78+.4*e.probability)
            if sub<=rm and sub<=add:
                row.append(sub)
                op.append(0 if match else 3)
            elif rm<=add:
                row.append(rm)
                op.append(1)
            else:
                row.append(add)
                op.append(2)
        moves.append(op)
        last=row
    i,j=n,m
    matches=[]
    while i or j:
        k=moves[i][j]
        if k==0:
            matches.append((i-1,j-1))
        i-=int(k!=2)
        j-=int(k!=1)
    matches.reverse()
    return matches,last[m]


def runs(matches):
    blocks=[]
    for i,j in matches:
        if blocks and blocks[-1][0]+blocks[-1][2]==i and blocks[-1][1]+blocks[-1][2]==j:
            blocks[-1][2]+=1
        else:
            blocks.append([i,j,1])
    return blocks


class Track:
    def __init__(self,alphabet,logp):
        p=np.ascontiguousarray(logp,np.float32)
        if (p.ndim!=2 or not 1<=len(p)<=320 or p.shape[1] not in (411,412) or
                not np.isfinite(p).all() or np.max(p)>.01):
            raise ValueError('Invalid acoustic posterior')
        self.alphabet=alphabet
        self.logp=p
        self.events=[]
        last=None
        for t,token in enumerate(np.argmax(p,axis=1).tolist()):
            if token:
                event=Event(token,t,float(np.exp(p[t,token])))
                if token!=last:
                    self.events.append(event)
                elif event.probability>self.events[-1].probability:
                    self.events[-1]=event
            last=token
        self.phones=tuple(e.phone for e in self.events)
        self.cache={}

    def hypotheses(self,text):
        # Each track is request-local. All guards use the same immutable
        # alignment. Keep only the last path, never whole-session transcripts.
        if getattr(self,'_text',None)==text and hasattr(self,'_path'):
            return self._path
        result=self._hypotheses(text)
        self._text=text
        self._path=result
        return result

    def _hypotheses(self,text):
        units=self.alphabet.split(text)
        if not 1<=len(units)<=150:
            return units,[],[]
        matches,_=align(units,self.events)
        blocks=[[0,0,0]]+runs(matches)+[[len(units),len(self.events),0]]
        holes=[]
        for i,(a,u,size) in enumerate(blocks[:-1]):
            for j in range(i+1,min(len(blocks),i+4)):
                b,v,after=blocks[j]
                hole=Hole(a+size,b,u+size,v,size,after)
                if j>i+1 and b-hole.a>3:
                    break
                if hole.missing<=0 or not (size or after):
                    continue
                holes.append(hole)
        return units,holes,matches

    def likelihood(self,text):
        """Marginal CTC log probability with a floor for isolated recognition errors."""
        seq=self.alphabet.phones(text)
        if seq in self.cache:
            return self.cache[seq]
        if not seq or -1 in seq or len(seq)>len(self.logp) or max(seq)>=self.logp.shape[1]:
            return None
        s=np.zeros(len(seq)*2+1,dtype=np.int32)
        s[1::2]=seq
        move=np.zeros(len(s),dtype=bool)
        move[2:]=(s[2:]!=s[:-2])&(s[2:]!=0)
        scores=np.maximum(self.logp[:,s],-10.).astype(np.float64)
        state=np.full(len(s),-np.inf)
        state[0]=0.
        for p in scores:
            first=state.copy()
            first[1:]=np.logaddexp(first[1:],state[:-1])
            second=np.logaddexp(first[2:],state[:-2])
            first[2:]=np.where(move[2:],second,first[2:])
            state=first+p
        value=float(np.logaddexp(state[-1],state[-2]))
        if not np.isfinite(value):
            return None
        self.cache[seq]=value
        return value
