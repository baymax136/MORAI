"""Training/development only. No reference, ASR or 4B output from the benchmark."""
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from hashlib import sha256
from pathlib import Path
import json
import random
import re
from corpus15 import h, load, save, letters
from phonetic13 import Index, HAN
from samples16 import choices
from data15 import blocked

SEED = 171218
MAX_SPAN = 8


def edit_span(x, y):
    left = 0
    while left < min(len(x), len(y)) and x[left] == y[left]:
        left += 1
    a, b = len(x), len(y)
    while min(a, b) > left and x[a-1] == y[b-1]:
        a -= 1
        b -= 1
    return left, a, b


def aligned(w):
    root = w/'actual16'
    for ref, rec in zip(load(root/'manifest.json'), load(root/'asr.json'), strict=True):
        assert ref['code'] == rec['code']
        assert rec['sha256'] == ref['sha256'] == sha256((root/(ref['code']+'.pcm')).read_bytes()).hexdigest()
        x, y = map(letters, (rec['segments'][0]['text'], ref['original']))
        if not 7 <= len(x) <= 86 or not HAN.fullmatch(x+y):
            continue
        match = SequenceMatcher(None, x, y, autojunk=False)
        if match.ratio() < .68:
            continue
        for op, i, j, p, q in match.get_opcodes():
            # Keep the surrounding ASR errors identical in both alternatives.
            if op == 'equal' or max(q-p,j-i)>MAX_SPAN:
                continue
            yield (x, x[:i]+y[p:q]+x[j:], 'asr-'+op, y)


def make(w, old, vocab, use_asr):
    index = Index(old/'model/readings.gz')
    ban = re.compile('|'.join(sorted(blocked())))
    parts = {'train': [], 'dev': []}
    registry = {key:set() for key in parts}
    # Reuse the same utterance split as 1.6. All variants of one source
    # stay together. Reserve both directions of every accepted edit.
    for t in load(w/'speech-train.json') + [r.split('\t')[2] for r in (w/'mt5/train.tsv').read_text('utf8').splitlines()]:
        s = re.sub(r'\s', '', t)
        if not 8 <= len(s) <= 86 or ban.search(s):
            continue
        key = h(s)
        split = 'dev' if int(key[:6], 16) % 12 == 0 else 'train'
        if key in registry[split]:
            continue
        registry[split].add(key)
        parts[split].append(s)
    # Build homophonic alternatives from the training partition only.
    pool = defaultdict(list)
    for c, _ in Counter(''.join(parts['train'])).most_common():
        if c in index.p and c in vocab:
            pool[index.p[c][0]].append(c)
    seen = set()
    output = {'train': [], 'dev': []}
    for phase in ('dev', 'train'):
        dev = phase == 'dev'
        rng = random.Random(SEED + dev)
        forbidden = registry['train' if dev else 'dev']
        def emit(x, y, kind, repeat=1):
            if x == y or min(len(x), len(y)) < 6 or max(len(x), len(y)) > 92:
                return
            if (x, y) in seen or (y, x) in seen:
                return
            keys = {h(x), h(y)}
            if keys & forbidden:
                return
            i, j, k = edit_span(x, y)
            if max(k-i, j-i)>MAX_SPAN or any(c not in vocab for c in x[i:j]+y[i:k]):
                return
            seen.add((x, y))
            registry[phase].update(keys)
            output[phase].extend([(x, y, i, j, k, kind)]*repeat)

        for s in parts[phase]:
            picks = choices(s, vocab, index)
            # Oversample holes cutting through a word and retain long holes
            # crossing several independent words. No masked position at runtime.
            for n in range(1, 9):
                valid = [(i, score) for i, size, score in picks if size==n]
                valid += [(i,0) for i in range(2,len(s)-n-1)
                          if HAN.fullmatch(s[i-1:i+n+1]) and (n>3 or not valid)]
                if valid:
                    i = max(valid,key=lambda p:(p[1]>0, rng.random()))[0]
                    emit(s[:i]+s[i+n:],s,'gap'+str(n))
                    if not dev and n<4:
                        i = rng.choice(valid)[0]
                        emit(s[:i]+s[i+n:],s,'gap'+str(n))
            if len(s)>=13 and not dev:
                width = rng.randrange(1,min(len(s)-6,9))
                if HAN.fullmatch(s[-width:]):
                    emit(s[:-width],s,'tail')
            eligible = [i for i,c in enumerate(s) if c in index.p and len(pool[index.p[c][0]])>1]
            rng.shuffle(eligible)
            for i in eligible[:1 if dev else 4]:
                possible = [a for a in pool[index.p[s[i]][0]][:12] if a!=s[i]]
                if possible:
                    emit(s[:i]+rng.choice(possible)+s[i+1:],s,'sound')
                token = s[i:i+2]
                if len(token)==2 and HAN.fullmatch(token):
                    words = [w for w in index.matches.get(index.read(token),()) if token!=w]
                    if words:
                        emit(s[:i]+rng.choice(words[:4])+s[i+2:],s,'compound')
            # Learn to reject longer but less coherent variants. Include high
            # frequency function words, repeats, and unrelated lexical material.
            for z in range(2 if dev else 6):
                i = rng.randrange(1,len(s))
                if z%3==0:
                    p = rng.choice(parts['train'])
                    start = rng.randrange(len(p))
                    inserted = p[start:start+rng.randint(1,8)]
                elif z%3==1:
                    inserted = rng.choice('的 了 是 其实 也是 这个 里面 应该 在 就 就是 那个 可以 比较 因为 如果 所以'.split())
                else:
                    inserted = s[i:i+rng.randint(1,4)]
                if HAN.fullmatch(inserted):
                    emit(s[:i]+inserted+s[i:],s,'extra')
            # Plausible but incorrect repairs, with the same missing boundaries.
            if len(s)>12:
                for _ in range(1 if dev else 2):
                    i = rng.randrange(2,len(s)-5)
                    n = rng.randrange(2,5)
                    j = rng.randrange(1,len(s)-n)
                    if HAN.fullmatch(s[i:i+n]+s[j:j+n]):
                        emit(s[:i]+s[j:j+n]+s[i+n:],s,'intrusion')
        if use_asr:
            for x, y, op, ref in aligned(w):
                if h(ref) in registry[phase] and not ban.search(x+y):
                    emit(x, y, op, 1 if dev else 8)
        rng.shuffle(output[phase])
    assert not registry['train'] & registry['dev']
    save(w/'pairs17-hashes.json',{key:sorted(vals) for key, vals in registry.items()})
    return output, {k:dict(base=len(parts[k]), pairs=len(rows), distinct=len(set(rows)),
                           counts=dict(Counter(t[-1] for t in rows))) for k, rows in output.items()}

