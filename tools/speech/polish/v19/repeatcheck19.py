"""Development-only adversarial stress test for *joint* phonetic spelling.

Starts from correct reference text. Offer the strongest alternative homophone
at all repeated mentions of one bigram simultaneously. The inverse test
corrupts every mention. This probes only semantic gates, no simulated audio
counts toward natural speech results.
"""
import argparse
from collections import defaultdict, Counter
from pathlib import Path
import re, sys
import numpy as np
from field19 import data, letters, fingerprint, save
from bench19 import NEW

NAMES = ['archive',*NEW,'headdev','arraydev','pause19','nearbydev','hesitatedev']


def terms(x):
    counts = defaultdict(list)
    for i in range(len(x)-1):
        counts[x[i:i+2]].append(i)
    for stem, places in counts.items():
        if (len(set(stem))<2 or len(places) not in (2,3) or places[0]<2 or
                places[-1]>len(x)-5 or any(j-i<7 for i,j in zip(places,places[1:]))):
            continue
        for k in (0,1):
            yield stem, k, tuple(i+k for i in places)


def stress(editor, corpus):
    from echoes19 import protected, confidence, readings
    words = editor.index
    m = editor.semantic.load()
    table = defaultdict(list)
    for c,tone in sorted(words.p.items()):
        if len(tone)==1 and c in m.vocab and m.vocab[c]>=5:
            table[tone].append(c)
    seen = set()
    tally = Counter()
    data0 = []
    for label,i,x in corpus:
        if x in seen or not 15<=len(x)<=94 or not re.fullmatch('[一-鿿]+',x):
            continue
        seen.add(x)
        for stem,k,pos in terms(x):
            tally['offered']+=1
            src = stem[k]
            code = words.p.get(src)
            if not code or protected(x) or src not in m.vocab:
                continue
            cands = []
            for letter in table[code]:
                if letter==src:
                    continue
                dest = stem[:k]+letter+stem[k+1:]
                y = x.replace(stem,dest)
                if any(ap==pos for ap,*_ in readings(words,x,y)):
                    cands.append((y,letter))
            if not cands:
                continue
            ids = m.encode(x).copy()
            for j in pos:
                ids[j+1]=4
            scores = m.predict([ids])[0]
            def priority(pair):
                return min(float(scores[j,m.vocab[pair[1]]]) for j in pos)
            y,letter = max(cands,key=priority)
            # Worst confusion in the direction away from the reference.
            harm = confidence(editor,x,y,pos)
            fix = confidence(editor,y,x,pos)
            tally.update(eligible=1,candidates=len(cands),falseProposal=int(harm is not None),
                         inverseAccepted=int(fix is not None))
            data0.append((label,i,x,y,pos,harm,fix))
            if harm is not None:
                print('failure',label,i,stem,letter,harm,flush=True)
    print(len(seen),tally,flush=True)
    return dict(n=len(seen),summary=dict(tally),manifest=fingerprint(data0))


def rows(work):
    for tag in NAMES:
        for i,z in enumerate(data(work,tag)):
            yield tag,i,letters(z['expected'])


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for key in ['work','model','output']:
        p.add_argument(key,type=Path)
    args=p.parse_args()
    sys.path[:0]=[str(args.model),str(args.model/'model')]
    from polish19 import Editor
    ed=Editor(args.model/'model',backend='cpu',threads=3)
    save(args.output,stress(ed,rows(args.work)))

