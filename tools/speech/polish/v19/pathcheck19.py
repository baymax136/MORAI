"""Independent exhaustive path counts and known missed-phone locations."""
import numpy as np
from types import SimpleNamespace
import lattice19 as lat


def check():
    # Exhaustive independent forward path evaluation on tiny transcripts.
    g=np.random.default_rng(190300)
    for n in range(1,5):
     for t in range(1,5):
      copy=g.uniform(.03,.98,(t,n));blank=g.uniform(.03,.9,t);extra=g.uniform(.01,.15,t);skip=g.uniform(.009,.3)
      c,o,p=lat.forward_backward(copy,blank,extra,skip)
      out=[np.zeros_like(a)for a in (c,o,p)];den=[0.]
      def visit(k,pos,val,arcs):
       if k==t:
        val*=skip**(n-pos)
        den[0]+=val
        ct=[0.]*(n+1)
        for i,(a,j) in enumerate(arcs):
         if a==0:out[0][i,j]+=val
         if a==1:out[1][i,j]+=val;out[2][i,j]+=val*ct[j];ct[j]+=1
        return
       for j in range(pos,n+1):
        v=val*skip**(j-pos)
        if j<n:visit(k+1,j+1,v*copy[k,j],arcs+[(0,j)])
        visit(k+1,j,v*extra[k],arcs+[(1,j)])
        visit(k+1,j,v*blank[k],arcs+[(2,j)])
      visit(0,0,1.,[])
      for a,b in zip(out,(c,o,p)):
       np.testing.assert_allclose(a/den[0],b,rtol=1e-10,atol=1e-12)


    for offset in range(4):
     for count in range(4):
      phones=[1,2,3];phones[offset:offset]=list(range(4,4+count))
      prob=np.full((2*len(phones),9),.000001)
      prob[1::2,0]=.999992
      prob[np.arange(0,2*len(phones),2),phones]=.999992
      obj=SimpleNamespace(logp=np.log(prob),simultaneous=np.zeros((len(prob),3)),alphabet=SimpleNamespace(mapping={'a':[1],'b':[2],'c':[3]}))
      v=lat.summary(obj,'abc')
      if count: assert v[:,0].argmax()==offset
      if count>=2: assert v[:,1].argmax()==offset
      assert abs(np.expm1(v[offset,0])-count)<.20
      assert abs(np.expm1(v[offset,1])-count*(count-1)/2)<.30

    print('16 exhaustive alignments, 16 impulse tests OK')


if __name__=='__main__':
    assert __debug__
    check()
