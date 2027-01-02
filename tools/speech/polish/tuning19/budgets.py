"""Check early termination against the unmodified modules, including ties and vetoes.

Run with the bundled Python runtime and a previously built R6 and R7.
No CUDA, audio devices, audio files, labels or string cache.
"""
from collections import Counter
from importlib.util import module_from_spec,spec_from_file_location
from pathlib import Path
from random import Random
from types import SimpleNamespace as Obj
from unittest.mock import patch
import argparse
import hashlib
import sys


def old(path,name):
    src=path/'model'/(name+'.py')
    import overlay
    assert hashlib.sha256(src.read_bytes()).hexdigest()==overlay.ORIGINAL['model/'+src.name]
    spec=spec_from_file_location('earlier_'+name,src)
    mod=module_from_spec(spec)
    sys.modules[spec.name]=mod
    spec.loader.exec_module(mod)
    return mod


class Decoder:
    models=None
    def __init__(self,lines):
        self.count=0
        self.lines=lines
    def decode(self,b):
        self.count+=1
        return self.lines[b[0]]


def check(original,updated):
    sys.path[:0]=[str(updated),str(updated/'model'),str(Path(__file__).resolve().parent)]
    import shorten19,seams19,residual19
    a,b,c=(old(original,k)for k in ('shorten19','seams19','residual19'))
    rng=Random(96677)
    stats=Counter()
    clips=[bytes([i])*(8-i)for i in range(8)]
    left,right='他们去了','然后回家'
    text=left+right
    fill=left+'山庄'+right
    first=left+'图书馆'+right
    second=left+'展览馆'+right
    plain='拍照留念'
    noise=[plain,'','然后','他们去',text,right]
    track=Obj(alphabet=Obj(split=lambda s:[Obj(start=i,end=i+1,value=v)for i,v in enumerate(s)]))
    agent=Obj(attribution=lambda *args,**kw:None)
    opt=Obj(start=700,end=1200,word='山庄',compare_left=left,compare_right=right,
            proposed=fill,support=5,strength=.8,observed=2,caution=False)
    stub=Obj(index=len(left),start=640,end=1200)
    for mod in (b,seams19):
        mod.excerpts=lambda *args:iter(clips)
        mod.choose_windows=lambda *args:iter([bytes([i])for i in range(8,12)])

    for mode in ('bridge','fragment'):
        for j in range(420):
            if mode=='bridge':
                lines=rng.choices(noise+[right,'山庄然后',fill,fill],k=8)
                if j%4==0:lines[:j%6+3]=[fill]*min(8,j%6+3)
            else:
                lines=rng.choices(noise+[first,first,second],k=8)+[first]*4
                if j%4==1:lines[:3]=[first]*3
                if j%4==2:lines[:6]=[first,second]*3
            def call(module):
                net=Decoder(lines)
                if mode=='bridge':
                    out=module.bridge_evidence(agent,track,text,bytes(71040),net,opt)
                else:
                    out=module.fragments(agent,track,left+'馆'+right,bytes(71040),net,stub)
                return out,net.count
            x,m=call(b)
            y,n=call(seams19)
            assert x==y and n<=m,(mode,j,x,y)
            stats[mode+'Early']+=int(n<m)
            stats[mode+'Full']+=int(bool(y))
            stats[mode]+=1
    for mask in range(256):
        lines=[text if mask>>i&1 else plain for i in range(8)]
        for whole in ((text,text),(text,fill)):
            prev,next_=Decoder(lines),Decoder(lines)
            x=a.residual_reads(prev,clips,text,whole,{})
            y=shorten19.residual_reads(next_,clips,text,whole,{},veto_only=True)
            assert (x is None)==(y is None) and 0<next_.count<=prev.count
            stats['veto']+=1

    u=track.alphabet.split(text)
    track.hypotheses=lambda t:(u,None,[(i,i)for i in range(len(t))])
    wave=bytes(81024)
    for mod in (c,residual19):
        mod.excerpts=lambda *args:iter(clips)
        mod.test_phrase=lambda *args:(fill,dict(accepted=1,added=2))
        mod.moment=lambda e:e*16
    for j in range(650):
        whole=rng.choice([(text,text),(fill,text),(fill,fill),(first,fill)])
        lines=rng.choices(noise+[fill,first,second],k=8)
        if j%7==0:
            whole=(fill,fill)
            lines=[fill]*8
        full=bool(j%2)
        terms=['山庄'] if j%5==1 else ()
        at=rng.choice([850,1050,1200,450,2400])
        gap=rng.choice([400,90,700,1200])
        score=rng.choice([.64,.77,.81,.96])
        tally=rng.choice([dict(multi=4,coverage=5,strong=4,extra=6),
                           dict(multi=0,coverage=4,strong=3,extra=3),
                           dict(multi=1,coverage=2,strong=1,extra=1)])
        if j%17==0:
            whole,lines,at,gap,score=(fill,fill),[fill]*8,930,520,.84
            tally=dict(multi=4,coverage=5,strong=4,extra=6)
        track.events=[220*i+(gap-220 if i>=4 else 0)for i in range(len(text))]
        event=residual19.Suspect(at,at-130,at+250,score,.8)
        def trial(module,short):
            net=Decoder(lines)
            trace={}
            module.assess=lambda *args:tally
            with patch.dict(sys.modules,shorten19=short):
                out=module.verify(agent,net,wave,text,event,whole,[track]*6,trace,full=full,terms=terms)
            return out,net.count,bool(trace.get('windows'))
        x,m,used=trial(c,a)
        y,n,kept=trial(residual19,shorten19)
        assert x==y and n<=m and used==kept,(j,x,y,m,n)
        stats['residual']+=1
        stats['residualEarly']+=int(n<m)
        if x:
            stats['automatic'if x[0]!=text else'manual']+=1
    assert all(stats[k]>0 for k in ('automatic','manual','bridgeEarly','fragmentEarly','residualEarly',
                                     'bridgeFull','fragmentFull'))
    print(dict(stats))


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('before',type=Path)
    p.add_argument('after',type=Path)
    args=p.parse_args()
    check(args.before,args.after)

