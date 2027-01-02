"""Small relational transformers on the three frozen text states. NumPy inference."""
from collections import Counter
import re
import numpy as np

PUNCT='，、。！：；？,.!?;:\n \t'
BREAKS='，。！？；,.!?;\n'
FINISH='。！？.!?\n'
QUOTES='《》“”‘’〈〉"「」【】'
PARTICLES='啊嗯呀吧呢哦呃哈啦嘛诶唔了着的么吗哪哎噢'
PRONOUN='我你他她它您咱谁们'
NUMS='零〇一二两三四五六七八九十百千万亿半几多'
TIME='点年号月日天时晚午早晨周期拜分秒夜今昨明后上下前'
COUNTER='个条份页杯只件张支盒组套盒箱辆瓶朵台页位家层段站间场斤克米度次双趟包根'
PREP='把到给让从被是叫在向为就要去想和对往跟由将于来'
BOUND='是把的了在到去给着好呢也那有要说和跟将那个他不下用叫做还'
MARK=re.compile(r'等(?:等|下|会|一等|一下)|不对|啊不|不行|口误|更正|错了?|不是|改(?:为|成|口|下|一下)|'
                r'算了|说反|颠倒|反了|记岔|弄混|说岔|换成|重新|才对|最终|最后|应该是|抱歉|对不起|确切|准确')
KEEP=re.compile(r'如果|可能|要是|只要|假如|保留|不能|必须|除非|都要|备选|好像|不要|原话|不能|或者|说的是|例如|听说')
NEG='不没未别勿无莫否甭非'
FEATURES=27
CONFIG={
    'dual3':{'context':(208,384,2,23),'revision':(192,352,3,14)},
    'dual2':{'context':(208,504,2,25),'revision':(200,402,3,14)}
}


def inputs(text,index):
    if not 1<=len(text)<=94:
        raise ValueError('Text window must have 1..94 characters')
    x='\x02'+text+'\x03'
    n=len(x)
    feats=np.zeros((n,FEATURES),np.float32)
    reads=[index.p.get(c,('',))[0] for c in x]
    names={p:i+1 for i,p in enumerate(sorted(set(reads)-{''}))}
    chars=np.array([ord(c) for c in x],np.int32)
    phones=np.array([names.get(p,0) for p in reads],np.int32)
    offsets=np.arange(n)
    equal=chars[:,None]==chars[None,:]
    pairs=(phones[:,None]==phones[None,:])&(phones[:,None]!=0)
    chapters=np.cumsum([int(c in BREAKS) for c in x])
    other=chapters[:,None]!=chapters[None,:]
    relation=((offsets[None,:]-offsets[:,None]).clip(-13,13)+13+
              np.where(equal,54,np.where(pairs,27,0))+other*81)
    repeated=equal&other
    sounds=pairs&other
    # Indicators of repeated runs in other clauses, with or without the same spelling.
    different=sounds&~equal
    prev=np.zeros_like(equal)
    prev[1:,1:]=equal[:-1,:-1]
    nxt=np.zeros_like(equal)
    nxt[:-1,:-1]=equal[1:,1:]
    for i,c in enumerate(x):
        feats[i,:17]=(c=='\x02',c=='\x03',c in PUNCT,c in FINISH,c in QUOTES,
              '一'<=c<='鿿',c.isascii() and c.isalpha(),c in NUMS or c.isdigit(),
              c in TIME,c in COUNTER,c in PREP,c in NEG,c in PARTICLES,c in PRONOUN,
              c in BOUND,i>0 and x[i-1] in BREAKS,i<n-1 and x[i+1] in BREAKS)
    for k,pat in enumerate((MARK,KEEP),17):
        for m in pat.finditer(x):
            feats[m.start():m.end(),k]=1
    feats[:,19:]=np.stack([(repeated&(offsets[:,None]>offsets[None,:])).any(1),
                          (repeated&(offsets[:,None]<offsets[None,:])).any(1),
                          different.any(1),(prev&repeated).any(1),(nxt&repeated).any(1),
                          ((prev|nxt)&different).any(1),equal.sum(1)>=3,offsets/(n-1)],axis=1)
    return feats,relation.astype(np.uint8)


def probabilities(x,axis=-1):
    y=np.exp(x-x.max(axis=axis,keepdims=True))
    return y/y.sum(axis=axis,keepdims=True)


def logprob(x,axis=-1):
    v=x-x.max(axis=axis,keepdims=True)
    return v-np.log(np.exp(v).sum(axis=axis,keepdims=True))


def norm(x,scale,bias):
    z=x-x.mean(-1,keepdims=True)
    return z*(1/np.sqrt((z*z).mean(-1,keepdims=True)+1.e-5))*scale+bias


def activate(x):
    return .5*x*(1+np.tanh(.7978845608028654*x*(1+.044715*x*x)))


class Span:
    def __init__(self,params,config):
        self.w=params
        self.width,self.hidden,self.depth,self.labels=config
        self.mix=probabilities(self.w['mix'],0)

    def __call__(self,layers,feats,relation):
        n=len(feats)
        w=self.w
        def norm0(x,name):
            return norm(x,w[name+'.weight'],w[name+'.bias'])
        def linear(x,name):
            return x@w[name+'.weight'].T+w[name+'.bias']
        a=sum(z[:n]*m for z,m in zip(layers,self.mix))
        x=norm0(linear(np.concatenate([a,feats],-1),'input'),'scale')
        for i in range(self.depth):
            pre=f'layers.{i}.'
            q,k,v=linear(x,pre+'triplet').reshape(n,3,8,-1).transpose(1,2,0,3)
            bias=w[pre+'bias.weight'][relation].transpose(2,0,1)
            weights=probabilities((q@k.transpose(0,2,1))*(q.shape[-1]**-.5)+bias)
            y=(weights@v).transpose(1,0,2).reshape(n,-1)
            x=norm0(x+linear(y,pre+'out'),pre+'n1')
            x=norm0(x+linear(activate(linear(x,pre+'inner')),pre+'outer'),pre+'n2')
        return linear(x,'label')


def tags(kind,text,mode,at):
    """Canonical labels over a half-open sequence. Positions refer to raw Unicode characters."""
    roles=np.zeros(len(text),np.int64)
    if mode==0:
        assert not at
        return roles
    if kind=='context':
        a,l,r,b,i,j=at
        assert 0<=a<=l<r<=b<=len(text) and 0<=i<j<=len(text) and (j<=a or i>=b)
        assert mode in (1,2) and (mode==1 or r-l==1)
        roles[a:l],roles[l:r],roles[r:b]=1,2,3
        if mode==1:
            assert text[i:j]==text[a:l]+text[r:b]
        else:
            assert text[i:i+l-a]==text[a:l] and text[i+l-a+1:j]==text[r:b]
        roles[i:i+l-a],roles[i+l-a:j]=4,5
    elif kind=='revision':
        p,e,q,u,v=at
        assert 0<=p<e<=q<u<v<=len(text)
        assert mode==1+int(e!=q)
        roles[p:e],roles[e:q],roles[q:u],roles[u:v],roles[v:]=1,2,3,4,5
    else:
        raise ValueError(kind)
    return roles


def result(kind,x,mode,at):
    if not mode:
        return x
    if kind=='revision':
        p,e,q,u,v=at
        return x[:p]+x[u:v]+x[e:q]+x[v:]
    a,l,r,b,i,j=at
    return x[:i]+x[a:b]+x[j:]


def positions(task,scores):
    b=6 if task=='context' else 5
    kind=logprob(scores[0,6+b:9+b])
    labels=logprob(scores[1:-1,:6],-1)
    pointers=logprob(scores[1:,6:6+b],0)
    lengths=logprob(scores[0,9+b:]) if task=='context' else None
    return kind,labels,pointers,lengths
