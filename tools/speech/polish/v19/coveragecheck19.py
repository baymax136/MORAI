"""Exhaustive small-alignment test including empty, repeated and very weak frames."""
from itertools import combinations
import numpy as np
from coverage19 import posterior,describe,PER_VIEW


def exhaustive(z):
    m,n=z.shape
    hit=np.zeros((m,n))
    l,r=(np.zeros((m,n+1))for _ in range(2))
    den=0.
    for length in range(min(m,n)+1):
        for u in combinations(range(m),length):
            for v in combinations(range(n),length):
                w=np.exp(sum(z[i,j]for i,j in zip(u,v)))
                den+=w
                for i,j in zip(u,v):hit[i,j]+=w
                for k in set(range(m))-set(u):
                    l[k,max([-1]+[j for i,j in zip(u,v)if i<k])+1]+=w
                    r[k,min([n]+[j for i,j in zip(u,v)if i>k])]+=w
    return hit/den,l/den,r/den


def test():
    rng=np.random.default_rng(192713)
    trials=0
    for m in range(1,7):
        for n in range(1,6):
            for scale in (0.,1.,10.,44.):
                grid=rng.standard_normal((m,n))*scale
                observed=posterior(grid)
                for a,b in zip(observed,exhaustive(grid),strict=True):
                    np.testing.assert_allclose(a,b,atol=2.e-12,rtol=2.e-12)
                trials+=1
    for m,n in ((1,1),(1,100),(132,1),(320,105),(127,86)):
        for scale in (.001,1.,6.,25.):
            z=rng.standard_normal((m,n))*scale
            a,l,r=posterior(z)
            for k in (l,r):
                np.testing.assert_allclose(k.sum(1)+a.sum(1),1.,atol=1.e-9)
            assert a.sum(0).max()<=1.00000001
            p=rng.standard_normal((m,412))*scale
            p=np.exp(p-p.max(1,keepdims=True))
            p/=p.sum(1,keepdims=True)
            take=p[:,1:1+n]
            v=describe(p,take,np.zeros(n,bool),np.zeros(m),take)
            assert np.isfinite(v).all() and v.shape==(n+1,PER_VIEW)
            trials+=1
    print('ok',trials)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    test()
