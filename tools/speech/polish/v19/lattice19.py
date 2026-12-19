"""Posterior alignment of Mandarin phones with optional skipped or extra sounds.

Marginalise over competing paths, including a run of unassigned phones at
one boundary. Each observation consumes one frame. A silent draft symbol
can be skipped before any observation or at the end. The expected number
of unordered pairs is a feature, *not* a calibrated probability.
"""
import numpy as np

SWAP=(3,4,7,8,14,16,18,24,26,30,35,39,45,46,48,49)


def forward_backward(copy,blank,extra,skip):
    t,n=copy.shape
    if blank.shape!=(t,) or extra.shape!=(t,):
        raise ValueError('Inconsistent frames')
    if not (1<=t<=320 and 1<=n<=100 and .009<=skip<=.3):
        raise ValueError('Invalid alignment')
    if not all(np.all(np.isfinite(a)) and np.all(a>=0) for a in (copy,blank,extra)) or np.any(blank+extra<=0):
        raise ValueError('Invalid alignment arc')
    m=n+1
    powers=skip**np.arange(m,dtype='d')
    inv=1/powers
    forward=np.zeros((t+1,m),'d')
    count=np.zeros_like(forward)
    stay=blank+extra
    forward[0,:]=powers
    for k in range(t):
        prev=forward[k]
        s=prev*stay[k]
        s[1:]+=prev[:-1]*copy[k]
        s=np.cumsum(s*inv)*powers
        # One derivative of the path polynomial, restricted to paths
        # which have remained at this exact gap since that insertion.
        r=count[k]*stay[k]+prev*extra[k]
        z=float(s.sum())
        forward[k+1]=s/z
        count[k+1]=r/z
    backward=np.zeros_like(forward)
    backward[t]=powers[::-1]
    for k in range(t-1,-1,-1):
        post=backward[k+1]
        s=post*stay[k]
        s[:-1]+=post[1:]*copy[k]
        s=(np.cumsum(s[::-1]*inv)*powers)[::-1]
        backward[k]=s/s.sum()
    # Each path takes exactly one non-epsilon arc at every frame.
    match=forward[:-1,:-1]*copy*backward[1:,1:]
    unused=forward[:-1]*backward[1:]
    denom=unused.sum(1)*stay+match.sum(1)
    inv=(extra/denom)[:,None]
    return match/denom[:,None],unused*inv,count[:-1]*backward[1:]*inv


def summary(track,s):
    ids=track.alphabet.mapping
    candidates=[tuple(u for u in ids.get(c,()) if u>0) for c in s]
    n=len(s)
    p=np.exp(track.logp.astype('d').clip(-36.,0.))
    p/=p.sum(1,keepdims=True)
    peak=p[:,1:].max(1)
    confidence=1.-p[:,0]
    # Repeated nonblank frames often represent a single long onset.
    carry=np.r_[0.,(p[1:,1:]*p[:-1,1:]).sum(1)]
    voiced=(confidence-.86*carry).clip(.00001,.99999)
    col=np.zeros((len(p),n),'d')
    for i,allowed in enumerate(candidates):
        if allowed:
            col[:,i]=p[:,allowed].sum(1)
    c=col/np.maximum(.00001,confidence[:,None])
    # Reserve a substitution arc for a weak or incorrectly heard syllable.
    weights=voiced[:,None]*(c+.009)
    blank=1.-voiced
    extra=voiced*(.034+.025*peak)
    match,o,two=forward_backward(weights,blank,extra,.042)
    prop=match.sum(0)
    fit=(c*match).sum(0)
    heard=fit/np.maximum(.001,prop)
    def left(x):
        return np.r_[0.,x]
    def right(x):
        return np.r_[x,0.]
    weak=1.-prop
    missing=o.sum(0)
    cluster=two.sum(0)
    frames=np.arange(len(p))[:,None]
    center=(frames*o).sum(0)/np.maximum(.001,missing)
    spread=(o*(frames-center)**2).sum(0)/np.maximum(.001,missing)
    center_match=(match*frames).sum(0)/np.maximum(.001,prop)
    gap=np.diff(np.r_[0.,center_match,len(p)])
    sign=np.clip((gap-len(p)/max(n,1))/4.,-2.,2.)
    concurrency=track.simultaneous[:,:2].max(1)
    features=np.column_stack((np.log1p(missing),np.log1p(cluster),o.max(0),two.max(0),
        (peak@o),(concurrency@o),np.sqrt(spread)/6.,sign,
        left(weak),right(weak),left(fit),right(fit),left(heard),right(heard),
        np.minimum(left(prop),right(prop)),np.minimum(left(fit),right(fit))))
    if not np.isfinite(features).all():
        raise ArithmeticError('Non-finite alignment')
    return features.clip(-3.,3.).astype('f')


def replace(base,track,x):
    values=base.copy()
    values[:,SWAP]=summary(track,x)
    return values
