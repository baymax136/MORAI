"""Generate word candidates from syllables, anchored re-decodes and local vocabulary.
No fixed source -> replacement pairs are required. The index contains independent words.
"""
from collections import defaultdict,Counter
from difflib import SequenceMatcher
from functools import lru_cache
import base64,gzip,hashlib,json,math,re

from context12 import QUOTE,CONTRAST,NUMBER, RISK_WORDS,safe_change,senses,compatible
from engine import STRONG, NOT, LITERAL_CONTEXT

HAN=re.compile('[一-鿿]+')
RESERVED=re.compile('账号|密码|姓名|地址是|名单|姓氏|编号|代号|收件人|路名|联系人|叫作|名为|外号|原话|人名|姓[一-鿿]|专有名|故意|原封|念成|听成|保持|写成|原词|不要改|逐字|原文|按原|叫什么|原来是|举个例子|笔名|他的名字|指的是|简称')
PARTICLES=set('及里外内跟由至往跟其却都本呢我你他她它们该就才想应该正很在有还都又会的得地着过了这那个谁怎么也啊吗吧呀呢哦嗯呃对和或把让将给并比跟于到从上下请而很就是以做去来能再次好和要可以新旧同中时大小全多再用为之被只向说看见到先别')
UNSAFE=(NUMBER,RISK_WORDS,STRONG,NOT)
POLY=set('重行长乐数还为发觉会得着藏做处和都系别')
def forbidden(text):
    return (QUOTE.search(text) or CONTRAST.search(text) or RESERVED.search(text) or
            LITERAL_CONTEXT.search(text) or re.search(r'["“”‘’《》「」\x60]|(?:还是|或者).{1,6}[？?]',text))

def clean(s):
    return re.sub(r'[^一-鿿a-zA-Z0-9]','',s).lower()

def fixed(s):
    return any(rx.search(s) for rx in UNSAFE)

def evidence(segments,pcm,reviews,stats):
    """The packet is a local cache entry, never authority to perform an operation."""
    if not isinstance(reviews,dict) or not isinstance(reviews.get('acoustic'),list) or pcm is None:
        return {}
    rows={}
    for obj in reviews['acoustic'][:64]:
        if not isinstance(obj,dict):continue
        i=obj.get('i')
        if type(i)!=int or i in rows or not 0<=i<len(segments):
            continue
        r=segments[i]
        a,b=(math.floor(r[k]*16+.5) for k in ('start','end'))
        if not 0<=a<b<=len(pcm)//2 or b-a>384000:continue
        key=hashlib.sha256(f'v13:{a}:{b}:'.encode())
        key.update(memoryview(pcm)[2*a:2*b])
        heard=obj.get('heard')
        if (key.hexdigest()!=obj.get('id') or not isinstance(heard,list) or len(heard)!=2 or
                any(not isinstance(t,str) or len(t)>512 for t in heard)):
            stats['staleAudio']+=1
            continue
        rows[i]=tuple(heard)
        stats['redecoded']+=len(heard)
    return rows

def difference(source,views):
    """Only short substitutions, never insert an unanchored tail from a second pass."""
    counts=Counter()
    a=clean(source)
    if len(a)<5 or len(a)>160:return counts
    for text in views:
        b=clean(text)
        if a==b or not b or abs(len(a)-len(b))>4:continue
        matcher=SequenceMatcher(None,a,b,autojunk=False)
        if matcher.ratio()<.67:continue
        ops=matcher.get_opcodes()
        for n,(op,i,j,k,l) in enumerate(ops):
            if op!='replace' or not 1<=j-i==l-k<=4:continue
            before=ops[n-1][2]-ops[n-1][1] if n and ops[n-1][0]=='equal' else 0
            after=ops[n+1][2]-ops[n+1][1] if n+1<len(ops) and ops[n+1][0]=='equal' else 0
            if before+after<4 or (i and not before) or (j<len(a) and not after):continue
            x,y=a[i:j],b[k:l]
            if HAN.fullmatch(x) and HAN.fullmatch(y) and not fixed(x+y):
                counts[(i,j,y)]+=1
    return counts

def sound(s):
    # Conflate only a small set of frequent initial/final confusions.
    return re.sub('([aei])ng$',r'\1n',re.sub('^([zcs])h',r'\1',s))

class Index:
    def __init__(self,path):
        data=json.loads(gzip.decompress(path.read_bytes()))
        self.retain=base64.b64decode(data.get('retain',''))
        self.words=data['words']
        self.p={c:tuple(v.split(',')) for c,v in data['phones'].items()}
        self.matches=defaultdict(list)
        for word in self.words:
            if len(word)>1 and all(c in self.p for c in word):
                self.matches[self.read(word)].append(word)
        for hits in self.matches.values():
            hits.sort(key=self.words.get,reverse=True)

    def read(self,s):
        return tuple(self.p.get(c,('',))[0] for c in s)

    def distance(self,x,y):
        if len(x)!=len(y):return 10
        d=0
        for a,b in zip(x,y):
            if a==b:continue
            if a not in self.p or b not in self.p:return 10
            p,q=self.p[a],self.p[b]
            if p[0]==q[0]:continue
            if set(p)&set(q):d+=.4
            elif sound(p[0])==sound(q[0]):d+=1
            else:return 10
        return d

    def support(self,s,i,j):
        # Compare only words which overlap the altered interval.
        best=0
        for start in range(max(0,i-4),i+1):
            for end in range(max(start+2,j),min(start+5,len(s))+1):
                value=self.words.get(s[start:end])
                if value:
                    best=max(best,value+4*(end-start-2))
        return best

    def protected(self,s,i):
        if not self.retain:return False
        for a in range(max(0,i-4),i+1):
            for b in range(max(a+2,i+1),min(len(s),a+5)+1):
                h=hashlib.blake2b(s[a:b].encode(),digest_size=16).digest()
                for pos in range(0,16,4):
                    k=int.from_bytes(h[pos:pos+4],'little') & ((1<<21)-1)
                    if not (self.retain[k//8] & (1<<(k%8))):break
                else:return True
        return False

    def offers(self,text,views,terms,stats):
        votes=difference(text,views)
        mapping=[m.start() for m in re.finditer('[一-鿿a-zA-Z0-9]',text)]
        for (i,j,y),amount in votes.items():
            l,r=mapping[i],mapping[j-1]+1
            x=text[l:r]
            if len(x)!=len(y) or self.distance(x,y)>1:continue
            stats['audioProposals']+=1
            if amount!=2:continue
            # Two nearby decodes must agree, with an improvement in *local* word support.
            a,b=text[max(0,l-5):l],text[r:r+5]
            old=self.support(a+x+b,len(a),len(a)+len(x))
            new=self.support(a+y+b,len(a),len(a)+len(x))
            if new<6 or new-old<2 or (len(x)==1 and (x in PARTICLES or y in PARTICLES)):continue
            # Present the surrounding word to the pointer model, rather than asking it
            # to guess a single glyph with no lexical boundary.
            for size in range(5,max(1,len(x)-1),-1):
                for start in range(max(0,r-size),min(l,len(text)-size)+1):
                    word=text[start:l]+y+text[r:start+size]
                    frequency=self.words.get(word)
                    if frequency and frequency+4*(size-2)==new:
                        yield 100+new-old,start,start+size,word,'复听'
        # Segmentation-free search. A known word is not itself evidence of an error.
        for run in HAN.finditer(text):
            s=run[0]
            if len(s)<3:continue
            for i in range(len(s)-1):
                for n in (5,4,3,2):
                    if i+n>len(s):continue
                    x=s[i:i+n]
                    if fixed(x):continue
                    l=run.start()+i
                    choices=terms.get(self.read(x),())
                    if len(choices)==1 and x!=choices[0] and not fixed(choices[0]) and n>=3 and x not in self.words:
                        if sum(a!=b for a,b in zip(x,choices[0]))==1:
                            yield 90+n,l,l+n,choices[0],'邻词'
                    if x in self.words:continue
                    for y in self.matches.get(self.read(x),())[:4]:
                        if fixed(y) or sum(a!=b for a,b in zip(x,y))!=1:continue
                        k=next(j for j in range(n) if x[j]!=y[j])
                        if n==2 and (any(c in PARTICLES for c in x+y) or self.words[y]<7):continue
                        if x[k] in PARTICLES or y[k] in PARTICLES:continue
                        if x[k] in POLY or y[k] in POLY:continue
                        j=i+k
                        old=self.support(s,j,j+1)
                        score=self.words[y]+4*(n-2)
                        if old>0 or self.protected(s,j) or score<7 or (n==2 and self.words.get(x[k],0)>=17):continue
                        # Reject boundaries where the untouched half clearly belongs to a different word.
                        if n==2 and self.support(s,i+1-k,i+2-k)>0:continue
                        yield score,l,l+n,y,'词组'

    def patch(self,text,views,terms,check,stats):
        if not text.strip() or len(text)>3000 or '·' in text or forbidden(text):return text
        options=sorted(self.offers(text,views,terms,stats),reverse=True)
        # Do not override a conflicting domain correction by cutting its word in half.
        occupied=[(i,j) for i,j,entry in senses(text) if compatible(entry,text[:i],text[j:])]
        applied=[]
        for point,i,j,y,tag in options[:24]:
            if stats['phoneChecks']>=10:break
            x=text[i:j]
            if any(i<b and j>a for a,b in occupied) or any(i<b and j>a for a,b,_ in applied):continue
            if any(a==i and b==j and t!=y and abs(point-score)<=2 for score,a,b,t,_ in options[:24]):continue
            context=text[max(i-13,0):j+13]
            if not safe_change(text,text[:i]+y+text[j:]) or fixed(x) or fixed(y):continue
            stats['phoneChecks']+=1
            p=check(x,y,context,tag)
            required={'复听':.36,'词组':.55 if j-i>=3 else .74,'邻词':.43}[tag]
            if p<required:
                stats['deferred']+=1
                continue
            applied.append((i,j,y))
            stats['fromAudio' if tag=='复听' else 'fromContext' if tag=='邻词' else 'fromReading']+=1
        result=text
        for i,j,y in sorted(applied,reverse=True):
            result=result[:i]+y+result[j:]
        return result if safe_change(text,result) else text

@lru_cache(maxsize=3)
def read_index(path,signature):
    if hashlib.sha256(path.read_bytes()).hexdigest()!=signature:
        raise ValueError('Reading index checksum')
    return Index(path)

def term_map(index,terms,text=''):
    table=defaultdict(list)
    if isinstance(terms,(list,tuple)):
        for term in terms[:64]:
            if isinstance(term,str) and 3<=len(term)<=5 and HAN.fullmatch(term) and all(c in index.p for c in term):
                key=index.read(term)
                if term not in table[key]:
                    table[key].append(term)
    # Phrases repeated separately in this draft are temporary vocabulary.
    # Never persist them, and abstain on conflicting homophones.
    for n in (3,4,5):
        local=Counter()
        for match in HAN.finditer(text[:4096]):
            s=match[0]
            local.update({s[j:j+n] for j in range(0,len(s)-n+1)})
        for term,freq in local.items():
            if freq>=2 and not fixed(term) and all(c in index.p for c in term):
                key=index.read(term)
                if term not in table[key]:table[key].append(term)
    return table
