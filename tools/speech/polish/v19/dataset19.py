"""Shared text sample format. Exclude duplicate prompts before fitting."""
from collections import Counter,defaultdict
from pathlib import Path
import random,re,sys
from field19 import digest,load,save,h,fingerprint
from spans19 import tags,result
from phonetic13 import Index

DICT='7197c3211ddd98962b036cdf40324d1ea2bfaa12bd028e68faa70111a88e12a8'
SEED=191218


def lexicon(work,root):
    source=work/'words/jieba/dict.txt'
    assert digest(source)==DICT
    table=load(root/'model/characters.json')
    words=[]
    freq=Counter()
    for line in source.read_text('utf-8-sig').splitlines():
        w,n,pos=line.split()
        if not (re.fullmatch('[一-鿿]{1,13}',w) and all(c in table for c in w)):
            continue
        if len(w)==1:
            freq[w]+=int(n)
        elif pos in ('n','vn','nt','ns','nz','l','i') and not re.search('[一二三四五六七八九十两零百千万不没]',w):
            words.append((w,int(n),pos))
    idx=Index(root/'model/readings.gz')
    variants=defaultdict(list)
    for c,n in freq.most_common():
        if c in idx.p and n>=20:
            variants[idx.p[c][0]].append(c)
    return words,idx,variants


class Samples:
    def __init__(self,work,kind):
        self.kind=kind
        self.work=work
        self.splits={'valid':[],'train':[]}
        self.keys={k:set() for k in self.splits}
        self.inputs=set()
        self.counts={k:Counter() for k in self.splits}

    def add(self,split,s,mode,at,category):
        if not 6<=len(s)<=93 or h(s) in self.inputs or re.search(r'[\r\n\t]',s):
            return False
        key=self.kind
        y=result(key,s,mode,at)
        if (h(s)==h(y))!=bool(mode==0):
            return False
        a,b={h(s),h(y)},self.keys['valid' if split=='train' else 'train']
        if a&b:
            return False
        tags(key,s,mode,at)
        self.inputs.add(h(s))
        self.keys[split].update(a)
        self.counts[split][category]+=1
        self.splits[split].append([s,mode,list(at)])
        return True

    def finish(self):
        assert not self.keys['train'].intersection(self.keys['valid'])
        for k,panel in self.splits.items():
            print(k,len(panel),dict(self.counts[k]),flush=True)
            random.Random(SEED+2).shuffle(panel)
        path=self.work/('text-'+self.kind)
        save(path/'examples.json',self.splits)
        save(path/'registry.json',{k:sorted(v) for k,v in self.keys.items()})
        save(path/'manifest.json',dict(counts=self.counts,sha=digest(path/'examples.json'),
              register=digest(path/'registry.json'),seed=SEED))
        return self.splits


def backgrounds(work):
    # Training side only. Keep naturally phrased confounders; never use a Qwen draft.
    items=load(work/'speech-train.json')
    items.extend(z.split('\t')[2] for z in (work/'mt5/train.tsv').read_text('utf8').splitlines())
    items.extend(z['expected'] for z in load(work/'aishelltrain/manifest.json'))
    return sorted(set(re.sub(r'\s','',z) for z in items if 8<=len(z)<=75))
