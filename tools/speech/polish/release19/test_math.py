"""Regression checks for safe early exits and the masked-batch fast path.

Run with the desktop engine and its runtime at the front of sys.path.
The CTC check is deterministic and does not use stored user speech.
"""
from pathlib import Path
import argparse
import sys


def ceiling(editor, count):
    from alignment19 import Alphabet, Track, Event
    import economy19
    import numpy as np
    orth = Alphabet(editor.index)
    rng = np.random.default_rng(19451213)
    eligible = sorted((char, alternatives) for char, alternatives in orth.mapping.items()
                      if len(char)==1 and '一'<=char<='鿿' and len(alternatives)>=2)
    assert len(eligible)>30
    primary={}
    for char,ids in orth.mapping.items():
        if len(char)==1 and '一'<=char<='鿿':
            for uid in ids:
                primary.setdefault(uid,[]).append(char)
    seen=0
    for i in range(count):
        # Mix polyphones, repeated phones, a Latin token and an ordinary
        # Mandarin phrase. Some alternate labels share the primary phone
        # of the preceding unit. CTC requires a blank only on those paths.
        picks = rng.integers(len(eligible),size=8)
        base = ''.join(eligible[j][0] for j in picks[:5])
        if i%3==0:base=base[:2]+' API '+base[2:]
        if i%5==0:base=base[:3]+base[0]+base[3:]
        path = orth.split(base)
        pos = int(rng.integers(0,len(path)+1))
        at = path[pos-1].end if pos else 0
        gap = [eligible[j] for j in picks[5:5+(i%3+1)]]
        if i%7==0:gap=[eligible[picks[0]]]*2
        values = rng.normal(-8.,4.,size=(int(rng.integers(14,41)),412)).clip(-30.,0.)
        events = [Event(opts[(i+1)%len(opts)],q+1,.8) for q,(ch,opts) in enumerate(gap)]
        track = Track(orth,values)
        bound = economy19.upper(track,path,pos,events)
        assert not np.isnan(bound)
        word = ''.join(ch for ch,opts in gap)
        before = track.likelihood(base[:at]+word+base[at:])
        if before is not None:
            assert bound>=before-1e-8
            seen+=1
        # Also compare other spellings for the same observed phones.
        for code in (0,1):
            letters = []
            for e in events:
                options = primary[e.phone]
                letters.append(options[code%len(options)])
            other = track.likelihood(base[:at]+''.join(letters)+base[at:])
            if other is not None:
                assert bound>=other-1e-8
                seen+=1
    assert seen>=count*2
    print('ctc',count,seen)


def slices(editor):
    import numpy as np
    import windows19
    signal=np.random.default_rng(53007)
    model=editor.semantic.load()
    done=0
    for t in (8,19,40,61,96):
        for n in (1,2,3,5,8):
            batch=[[2,*signal.integers(5,7374,size=t-2-(j%3)).tolist(),3] for j in range(n)]
            raw,aux=model.hidden(batch)
            for a,b in ((1,4),(t-6,t),(t-1,t+4)):
                z,q=windows19.window(model,batch,a,b,True)
                assert np.array_equal(raw[:,a:b],z)
                assert len(aux)==len(q) and all(np.array_equal(x[:,a:b],y) for x,y in zip(aux,q))
                sub,none=windows19.window(model,batch,a,b,False)
                assert not none and np.array_equal(sub,z)
                done+=1
    for bad in ([], [[2,4,7374,3]]*2, [[2,-1,3]]*3, [[2,3]]*9, [[2]+[4]*96+[3]]*2, [[1,3]]*2):
        try:
            windows19.window(model,bad,1,3)
        except ValueError:
            continue
        raise AssertionError('An invalid batch reached the encoder')
    print('masks',done,model.provider.device)


def prefixes(count):
    """Every prefix of an admissible panel must survive the upper bounds."""
    from types import SimpleNamespace
    from random import Random
    import linking19,economy19
    rng=Random(19054713)
    passed=shortcuts=0
    patch='红茶放进茶杯'
    old='红茶放到茶杯'
    for j in range(max(4096,count*4)):
        c=SimpleNamespace(left='红茶',right='茶杯',old='放到' if j%3 else '',word='放进',
                          replacement=bool(j%3),votes=1 if j%3==1 else 2,
                          before='刚刚把这红茶放到茶杯和放到茶杯',a=7,b=9)
        pool=(patch,old,patch+patch,'','其他','红茶放进','放进茶杯','。'.join([old]*2),
              ' ' + patch+'。','是'*160+patch)
        rate=rng.choice((0.,.35,.62,.76,.81,.95,1.))
        rows=[patch if rng.random()<rate else rng.choice(pool) for _ in range(20)]
        wanted=linking19.vote(c,rows[:12],rows[12:])
        used=[]
        rec=SimpleNamespace(decode=lambda k:used.append(k)or rows[k],models=None)
        stats={}
        answer=economy19.verify_link(SimpleNamespace(attribution=lambda *a,**k:True),rec,
                    b'',patch,SimpleNamespace(**vars(c),out=patch),100,300,
                    list(range(12)),list(range(12,20)),stats,linking19.vote)
        assert answer==((wanted,True)if wanted else None)
        assert used==list(range(len(used))) and stats['windows']==len(used)
        if wanted:passed+=1
        if len(used)<20:shortcuts+=1
    assert min(passed,shortcuts)>250
    print('prefixes',j+1,passed,shortcuts)


def main():
    if not __debug__:raise RuntimeError('Run without Python optimization')
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('--count',type=int,default=1024)
    p.add_argument('--backend',choices=['cuda','cpu'],default='cpu')
    args=p.parse_args()
    sys.path[:0]=[str(args.root),str(args.root/'model')]
    import polish19
    assert Path(polish19.__file__).resolve()==(args.root/'polish19.py').resolve()
    ed=polish19.Editor(args.root/'model',threads=2,backend=args.backend,faithful=True)
    prefixes(args.count)
    ceiling(ed,args.count)
    slices(ed)


if __name__=='__main__':
    main()
