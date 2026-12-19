"""Training and development examples. No user recordings or comparator outputs."""
import random,hashlib,re,sys,json
from pathlib import Path
from collections import Counter
from difflib import SequenceMatcher
from corpus15 import h,save,load,letters
from data15 import blocked
from phonetic13 import Index

SEED=161218
HAN=re.compile(r'[一-鿿]+')
STOP=set('有没无不别非禁止取消否请让应允免未零〇一二三四五六七八九十百千万亿我你您他她它们嗯啊呃哦')
def choices(text,vocab,idx):
    picks=[]
    for m in HAN.finditer(text):
        for i in range(max(2,m.start()+1),min(len(text)-2,m.end())):
            for n in range(1,min(4,m.end()-i+1)):
                w=text[i:i+n]
                if i+n>len(text)-2 or set(w)&STOP or any(c not in vocab for c in w):continue
                if w[:1]==text[i-1] or w[-1:]==text[i+n]:continue
                support=max((idx.words.get(text[a:b],0)+2*(b-a-2)
                             for a in range(max(m.start(),i-3),i+1)
                             for b in range(max(i+n,a+2),min(m.end(),a+5)+1)
                             if text[a:b] in idx.words and (a<i or b>i+n)),default=0)
                picks.append((i,n,support))
    return picks

def natural(w,dev,deny,vocab):
    src=w/'actual16'
    seen=set()
    counts=Counter()
    samples=[]
    for r,q in zip(load(src/'manifest.json'),load(src/'asr.json'),strict=True):
        assert r['code']==q['code'] and r['sha256']==q['sha256']==hashlib.sha256((src/(r['code']+'.pcm')).read_bytes()).hexdigest()
        x,y=map(letters,(q['segments'][0]['text'],r['original']))
        if not 7<=len(x)<=86 or not HAN.fullmatch(x) or x in seen or {h(x),h(y)}&(dev|deny):continue
        counts['usable']+=1
        seen.add(x)
        if x==y:
            counts['controls']+=1
            samples.append((x,-1,''))
            continue
        a=SequenceMatcher(None,x,y,autojunk=False)
        if a.ratio()<.70:continue
        for op,i,j,b,e in a.get_opcodes():
            if op!='insert' or not 1<=e-b<=3 or not (2<=i<=len(x)-2):continue
            word=y[b:e]
            if x[i-2:i]!=y[b-2:b] or x[i:i+2]!=y[e:e+2]:continue
            if set(word)&STOP or any(c not in vocab for c in word):continue
            if word in x[max(0,i-len(word)):i+len(word)]:continue
            restored=x[:i]+word+x[i:]
            if h(restored) in dev|deny:continue
            counts['aligned']+=1
            samples.append((x,i,word))
            break
    return counts,samples

def make(w,vocab,adapt):
    idx=Index(w/'readings.gz')
    # Exclude test utterances by digest, never read recognition outcomes.
    held={h(r[k]) for name in ['read15','read16','session15','session16']
          for r in load(w/name/'manifest.json') for k in ['original','expected']}
    reg={'train':set(),'dev':set()}
    blocked_words=re.compile('|'.join(sorted(blocked())))
    examples={k:[] for k in reg}
    for line in load(w/'speech-train.json')+[r.split('\t')[2] for r in (w/'mt5/train.tsv').read_text('utf8').splitlines()]:
        t=re.sub(r'\s+','',line)
        key=h(t)
        if not 8<=len(t)<=86 or key in held or blocked_words.search(t):continue
        split='dev' if int(key[:6],16)%12==0 else 'train'
        if key in reg[split]:continue
        reg[split].add(key)
        options=choices(t,vocab,idx)
        if options:examples[split].append((t,options))
    if adapt:
        for k,values in load(w/'detect-hashes.json').items():reg[k].update(values)
        info,actual=natural(w,reg['dev'],held,vocab)
    else:info,actual={},[]
    # Include shorter clear conversational turns as preservation examples.
    info=dict(info,base=len(examples['train']),devBase=len(examples['dev']))
    rows={}
    for split in ('dev','train'):
        dev=split=='dev'
        other='train' if dev else 'dev'
        rng=random.Random(SEED+dev+int(adapt and not dev)*91)
        rows[split]=out=[]
        for text,picks in examples[split]:
            out.append((text,-1,''))
            # Balance anchored, partial and multi-character omissions.
            for width in (1,2,3):
                eligible=[p for p in picks if p[1]==width]
                rng.shuffle(eligible)
                eligible.sort(key=lambda p:(p[2]>0,rng.random()),reverse=True)
                for i,n,_ in eligible[:1 if dev else (2 if adapt else 4)]:
                    x=text[:i]+text[i+n:]
                    key=h(x)
                    if key in held or key in reg[other]:continue
                    reg[split].add(key)
                    out.append((x,i,text[i:i+n]))
        if not dev:
            for x,i,word in actual:
                reg[split].update([h(x),h(x[:i]+word+x[i:])])
                out.extend([(x,i,word)]*(10 if word else 3))
        info[split]=dict(Counter(len(z) for _,_,z in out))
        rng.shuffle(out)
    assert not reg['train']&reg['dev'] and not held&(reg['train']|reg['dev'])
    return rows,info,{k:sorted(v) for k,v in reg.items()}
