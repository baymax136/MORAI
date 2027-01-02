"""Paired candidate selection, including controls with the same possible edit."""
from collections import Counter
import hashlib
import json
import random
from focus import clean
from judge import letters
from lexicon12 import ENTRIES
from prompt12 import query, lexical_query
from practice12 import carrier, SEED, slot_data, dataset as ordinary


def paired(work,parent,lexical=False):
    dev,train,chars,registry,stats=ordinary(work,parent,True)
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    # Exclude all earlier development items from the extra training pass.
    prior=json.loads((work/'language-hashes.json').read_text('utf8'))
    forbid=set(registry['dev']+prior['dev'])
    existing=set(registry['train']+prior['train'])
    seen=set()
    tally=Counter()
    for part,data in (('dev',dev),('train',train)):
        rng=random.Random(SEED+201+int(part=='dev'))
        added=set()
        for e in ENTRIES:
            for turn in range(12 if part=='dev' else 146):
                positive=turn%2==0
                a,b=carrier(rng,e,positive)
                if not positive and turn%5==1:
                    # Hard negatives are about the term itself, even with a compatible cue.
                    a,b=carrier(rng,e,True)
                    a+=rng.choice(['原话是','写的就是','保留原词','照原样写','逐字写','我说的是这个字'])
                elif not positive and turn%5==3:
                    a,b=rng.choice(['这是','大家刚才在说','你听到','我们刚提到了','请再读一遍','这里指的就是']),rng.choice(['吗','了','的含义','这个词','两个字','。'])
                row=clean(a)+clean(e.source)+clean(b)
                words,marks,_,_=zip(*row)
                index=len(clean(a))
                src=letters(''.join(words))
                dst=letters(a+e.target+b) if positive else src
                h={hashlib.sha256(x.encode()).hexdigest() for x in (src,dst)}
                if src in seen or h&(existing if part=='dev' else forbid):
                    continue
                if len(row)+len(e.target)+(14 if lexical else 0)>112:continue
                seen.add(src)
                added.update(h)
                feats=(lexical_query if lexical else query)(words,marks,index,e,vocab)
                r=(feats,[0],[0],[0],[0]*len(feats[0]))
                if positive:
                    r=slot_data(r,0 if lexical else index,e,chars)
                data.append(r)
                tally[part+('-accept' if positive else '-keep')]+=1
        if part=='dev':
            forbid.update(added)
        registry[part]=sorted(set(registry[part])|added)
    stats['queries']=tally
    return dev,train,chars,registry,stats
