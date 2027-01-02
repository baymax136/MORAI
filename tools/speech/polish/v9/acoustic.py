"""Small local acoustic check for ASR cut points. Returns no fingerprint or transcript."""
import numpy as np

EDGE=np.round(512*700*(np.exp(np.linspace(np.log(1+90/700),np.log(1+7100/700),29))-1)/16000).astype(int)
WINDOW=np.hanning(480).astype('f')
COSINE=np.cos(np.pi/28*(np.arange(28)+.5)*np.arange(1,16)[:,None]).astype('f')


def matrix(pcm):
    if len(pcm)<6400:
        return None
    x=pcm.astype('f')/32768
    frames=np.lib.stride_tricks.sliding_window_view(x,480)[::320]
    energy=np.sqrt(np.mean(frames**2,axis=1))
    if not np.isfinite(energy).all() or energy.max()<.004:
        return None
    active=energy>max(.0025,np.percentile(energy,82)*.115)
    if active.sum()<16:
        return None
    x[1:]-=.965*x[:-1]
    spec=np.abs(np.fft.rfft(frames[active]*WINDOW,n=512))**2
    bands=np.log(np.add.reduceat(spec,EDGE,axis=1)[:,:-1]+.000001)
    coeff=bands@COSINE.T
    coeff-=np.mean(coeff,axis=0)
    norm=np.linalg.norm(coeff,axis=1,keepdims=True)
    if np.median(norm)<1:
        return None
    return coeff/np.maximum(.1,norm)


def similarity(lead,next_take):
    """Constrained DTW with open end. Only compare a prefix, not whole sentences."""
    a=matrix(lead[:84800])
    b=matrix(next_take[:105600])
    if a is None or b is None or len(b)<.65*len(a):
        return None
    b=b[:round(len(a)*1.42)+4]
    cost=1.-np.clip(a@b.T,-1.,1.)
    n,m=cost.shape
    v=np.full((n+1,m+1),np.inf)
    v[0,:min(4,m)]=0
    # Match one, two or half a feature step, penalising local time stretching.
    for i in range(1,n+1):
        lo=max(1,int(.67*i)-4)
        hi=min(m,round(1.42*i)+4)
        if hi<lo:
            return None
        j=np.arange(lo,hi+1)
        best=v[i-1,j-1].copy()
        if i>=2:
            best=np.minimum(best,v[i-2,j-1]+cost[i-2,j-1]+.07)
        q=j[j>=2]
        if len(q):
            best[-len(q):]=np.minimum(best[-len(q):],v[i-1,q-2]+.07)
        v[i,j]=cost[i-1,j-1]+best
    score=1.-float(v[n,max(1,int(.69*n)):].min())/n
    return max(-1.,score) if np.isfinite(score) else None
