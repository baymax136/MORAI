"""Sample corruptions on the fly. The exclusion list never provides a replacement."""
import re,random,json
from collections import defaultdict,Counter
from difflib import SequenceMatcher
from pathlib import Path
from phonetic13 import Index
from corpus15 import h,load,save,SEED
import hashlib
from judge import letters

def blocked():
    here=Path(__file__).resolve().parent
    challenge=load(here/'challenge15.json')+load(here.parent/'v14/challenge14.json')
    return {q[k] for q in challenge if q['group']=='词义库外' or q.get('pair') and q['group'] in ['正常同音','陌生词纠错'] for k in ['source','target']}

def populate(w,vocab,adapt):
    index=Index(w/'readings.gz')
    denied=blocked()
    ban=re.compile('|'.join(sorted(denied)))
    # Hashes of the real evaluation phrases only veto training, never generate examples.
    test=set()
    for file in [w/'session15/manifest.json',w/'read15/manifest.json']:
        for q in load(file):test.update(h(q[k]) for k in ['original','expected'])
    registry={'train':set(),'dev':set()}
    rows={'train':[],'dev':[]}
    counts=Counter()
    real=[]
    def permitted(s):return not ban.search(s) and h(s) not in test
    for line in load(w/'speech-train.json')+[r.split('\t')[2] for r in (w/'mt5/train.tsv').read_text('utf8').splitlines()]:
        s=re.sub(r'\s','',line)
        if not 7<=len(s)<=86 or not permitted(s):continue
        key=h(s)
        if key in registry['train'] or key in registry['dev']:continue
        part='dev' if int(key[:6],16)%12==0 else 'train'
        registry[part].add(key)
        rows[part].append(s)
    if adapt:
        for k,vals in load(w/'open-hashes.json').items():registry[k].update(vals)
        folder=w/'actual15'
        for case,asr in zip(load(folder/'manifest.json'),load(folder/'asr.json'),strict=True):
            assert case['code']==asr['code']
            assert case['sha256']==asr['sha256']==hashlib.sha256((folder/(case['code']+'.pcm')).read_bytes()).hexdigest()
            x,y=map(letters,(asr['segments'][0]['text'],case['original']))
            if not permitted(x) or not permitted(y) or {h(x),h(y)}&registry['dev']:continue
            if not 7<=len(x)<=85 or not re.fullmatch('[一-鿿]+',x):continue
            z=list(x)
            counts['pairs']+=1
            if x!=y:counts['different']+=1
            matcher=SequenceMatcher(None,x,y,autojunk=False)
            if matcher.ratio()<.67:continue
            for op,a,b,c,d in matcher.get_opcodes():
                if op!='replace' or not 1<=b-a==d-c<=4 or index.distance(x[a:b],y[c:d])>1:continue
                if set(x[a:b]+y[c:d])&set('他她它的地得啊哦呃嗯那哪你我您们吗么啦吧着过了做作'):continue
                if all(k in vocab for k in x[a:b]+y[c:d]):z[a:b]=y[c:d]
            z=''.join(z)
            if not permitted(z) or h(z) in registry['dev']:continue
            if x!=z or x==y:
                real.append((x,z))
                counts['correct' if x!=z else 'keep']+=1
                registry['train'].update((h(x),h(y),h(z)))
    assert not registry['train']&registry['dev']
    assert not (registry['train']|registry['dev'])&test
    groups=defaultdict(list)
    for word,weight in index.words.items():
        if len(word)>3 or any(c not in vocab for c in word) or ban.search(word):continue
        groups[index.read(word)].append(word)
    for c in vocab:
        if len(c)==1 and c in index.p and c not in groups[index.read(c)]:groups[index.read(c)].append(c)
    for bucket in groups.values():bucket.sort(key=lambda v:(-index.words.get(v,0),v))
    def choices(s):
        spans=[]
        for p in range(len(s)):
            for n in (1,2,3):
                term=s[p:p+n]
                if len(term)<n or any(t not in index.p or t not in vocab for t in term):continue
                if n>1 and term not in index.words:continue
                terms=groups.get(index.read(term),())
                if len(terms)>1:
                    spans.append((p,n,[t for t in terms if t!=term]))
        return spans
    catalog={k:[(s,choices(s)) for s in texts] for k,texts in rows.items()}
    counts.update({k:len(v) for k,v in catalog.items()})
    counts['excludedTerms']=len(denied)
    registry={k:sorted(v) for k,v in registry.items()}
    return catalog,real,registry,counts,ban

def examples(catalog,real,vocab,ban,part,seed,reps,registry):
    rng=random.Random(seed)
    ids=lambda s:[2]+[vocab.get(c.lower(),1) for c in s]+[3]
    records=[]
    counts=Counter()
    for s,options in catalog[part]:
        target=ids(s)
        if not options:continue
        # Correct complete homophones along with sparse glyph confusions.
        words=[r for r in options if r[1]>1]
        for k in range(reps):
            x=list(s)
            if k==reps-1:
                # Leave some negative examples untouched.
                pass
            else:
                pattern=words if words and rng.random()<.72 else options
                i,n,bucket=rng.choice(pattern)
                x[i:i+n]=rng.choice(bucket[:rng.choice([3,8,20])])
                if len(s)>15 and rng.random()<.42:
                    j,m,b=rng.choice(options)
                    if abs(j-i)>4:x[j:j+m]=rng.choice(b[:8])
            row=''.join(x)
            if ban.search(row):continue
            digest=h(row)
            if digest in registry['dev' if part=='train' else 'train']:continue
            registry[part].add(digest)
            source=ids(row)
            if part=='train' and row!=s and rng.random()<.18:
                j=rng.randrange(1,len(source)-1)
                for t in range(j,min(len(source)-1,j+rng.choice((1,1,2)))):
                    if source[t]>4:source[t]=4
            records.append((source,target))
            counts['synthetic' if row!=s else 'clean']+=1
    if part=='train':
        for x,z in real:
            times=20 if x!=z else 2
            records.extend([(ids(x),ids(z))]*times)
            counts['correctViews' if x!=z else 'keepViews']+=times
    return records,dict(counts)
