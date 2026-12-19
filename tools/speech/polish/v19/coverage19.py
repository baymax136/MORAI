"""Posterior evidence for unaccounted-for speech between draft characters.

Let W[i,j] be the odds of matching frame i to character j instead of
leaving both unmatched. A path is a strictly monotone set of pairs, so
two unpaired items cannot be counted twice by changing their skip order.
Marginalize over the paths. Keep the two possible attachments of an
unmatched frame (left and right) separate when intervening text is weak.

The posterior is a feature, never permission to emit the most likely
phone, to replace a weak syllable or to change a name.
"""
import numpy as np

PER_VIEW=40
EXTRA=PER_VIEW*3
CONFIG=dict(features=218+EXTRA,hidden=48,outputs=10,dilations=[1,2,4,1,2,1])


def scan(logw):
    """Log prefix sums and log sums ending with the last column paired."""
    m,n=logw.shape
    table=np.zeros((m+1,n+1),dtype=np.float64,order='F')
    last=np.full_like(table,-np.inf)
    last[:,0]=0.
    for j in range(n):
        end=last[1:,j+1]
        np.logaddexp.accumulate(logw[:,j]+table[:-1,j],out=end)
        np.logaddexp(table[1:,j],end,out=table[1:,j+1])
    return table,last


def posterior(logw):
    a,b=scan(logw)
    c,d=scan(logw[::-1,::-1])
    c,d=c[::-1,::-1],d[::-1,::-1]
    total=a[-1,-1]
    match=np.exp(a[:-1,:-1]+logw+c[1:,1:]-total)
    left=np.exp(b[:-1]+c[1:]-total)
    right=np.exp(a[:-1]+d[1:]-total)
    return match,left,right


def character_map(alphabet,symbols,x):
    phones=[alphabet.mapping.get(c,()) for c in x]
    chars=np.array([max(1,symbols.find(c))for c in x])
    limited=[(i,idx)for i,idx in enumerate(phones)if len(idx)>1]
    first=np.array([seq[0]if seq else 0 for seq in phones])
    return first,limited,chars


def column(p,first,limited):
    out=p[:,first].copy(order='C')
    out[:,first==0]=0.
    for i,seq in limited:
        out[:,i]=p[:,seq].sum(1)
    return np.minimum(out,1.)


def describe(probs,selected,unseen,overlap,companion,skip=.15,delete=.15):
    """For one view collect evidence on each of the n+1 boundaries."""
    m,n=selected.shape
    quiet=probs[:,0].clip(0.,1.)
    voiced=1.-quiet
    competing=probs[:,1:].max(1)
    top=probs[:,1:].argmax(1)
    # Do not interpret a prolonged vowel or a split CTC peak as two words.
    same=top[1:]==top[:-1]
    discount=np.maximum(np.r_[0.,competing[:-1]*same],np.r_[competing[1:]*same,0.])
    edge=np.maximum(0.,1.-discount)
    base=quiet+skip*voiced
    # A substitution can absorb some of the mismatched probability. A
    # rare out-of-inventory ideograph has less discriminative value.
    likelihood=selected+(voiced[:,None]-selected).clip(0.,1.)*.015
    likelihood[:,unseen]=voiced[:,None]*.075
    logw=np.log((likelihood+1.e-12)/(delete*base[:,None]))
    match,left,right=posterior(logw)
    hidden=(skip*voiced/base)*edge
    r1=hidden[:,None]*left
    r2=hidden[:,None]*right
    residual=.5*(r1+r2)
    def moments(weights):
        mass=weights.sum(0)
        a=weights/(mass+1.e-8)
        t=np.arange(m)[:,None]
        point=(t*a).sum(0)
        deviation=np.sqrt(((t-point)**2*a).sum(0))
        return mass,point,deviation
    retention,pos,spread=moments(match)
    mass,when,radius=moments(residual)
    competing_pos=competing[:,None]
    clear=(competing_pos-selected<=1.e-6)
    confirm=(match*clear).sum(0)
    certain=(match*selected).sum(0)
    peak=match.max(0)
    agree=(match*companion).sum(0)
    # Left/right nearest anchors, and text skipped between them.
    sides=[]
    for v in (retention,confirm,certain,peak,spread/4.,agree):
        sides.extend((np.r_[0.,v],np.r_[v,0.]))
    n0=np.r_[-1.,pos]
    n1=np.r_[pos,float(m)]
    near=np.maximum(np.c_[np.zeros(m),selected],np.c_[selected,np.zeros(m)])
    other=np.maximum(np.c_[np.zeros(m),companion],np.c_[companion,np.zeros(m)])
    likely=residual*competing_pos
    free=residual*(competing_pos-near).clip(0.,1.)
    disjoint=free*(1.-other)
    unique=disjoint*(1.-overlap[:,None])
    adjacent=(unique[1:]*unique[:-1]).sum(0)
    # A high mass at a single uncertain peak gives different evidence from
    # two non-adjacent, stable emissions. Compute pair masses in linear time.
    def pairs(p):
        return .5*(p.sum(0)**2-(p*p).sum(0))
    evidence=[mass,residual.max(0),radius/3.,r1.sum(0),r2.sum(0),r1.max(0),r2.max(0),
              np.abs(r1-r2).sum(0),likely.sum(0),likely.max(0),free.sum(0),free.max(0),
              disjoint.sum(0),disjoint.max(0),unique.sum(0),unique.max(0),adjacent,
              pairs(residual),pairs(free),pairs(unique)-adjacent,(residual*overlap[:,None]).sum(0),
              (residual*(1.-edge[:,None])).sum(0),(n1-n0)/4.,
              (when-n0)*mass.clip(0.,1.)/4.,(n1-when)*mass.clip(0.,1.)/4.,
              (residual*near).sum(0),(residual*other).sum(0),(residual*clear.max(1)[:,None]).sum(0)]
    values=np.stack([*sides,*evidence],1).clip(-4.,4.).astype('f')
    if values.shape!=(n+1,PER_VIEW)or not np.isfinite(values).all():raise ValueError('Acoustic coverage')
    return values


def extra(alphabet,x,late,early,glyph,overlap,symbols):
    if not (1<=len(x)<=105 and 1<=len(late)==len(early)==len(glyph)==len(overlap)<=320):
        raise ValueError('Unpaired acoustic streams')
    lp=np.exp(np.asarray(late,dtype='f'))
    ep=np.exp(np.asarray(early,dtype='f'))
    cp=np.exp(np.asarray(glyph,dtype='f'))
    first,limited,chars=character_map(alphabet,symbols,x)
    a=column(lp,first,limited)
    b=column(ep,first,limited)
    c=cp[:,chars].copy(order='C')
    # The generic OOV character is never a lexical vote.
    c[:,chars==1]=0.
    known=first==0
    frame=np.asarray(overlap,dtype='f').clip(0.,1.)
    out=np.column_stack((describe(lp,a,known,frame,b),describe(ep,b,known,frame,a),
                         describe(cp,c,chars==1,frame,(a+b)*.5,skip=.2,delete=.28)))
    return out
