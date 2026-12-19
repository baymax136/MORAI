"""Deletion-only editing study. Read just the raw Qwen draft while labeling.

The question is which clearly unintentional repetitions or interruptions
can be deleted without loss. Keep unsure uses, answers, emphases and all
facts. Changes to content and inserted wording are outside this study.
A normalized mismatch is not necessarily a meaning error. Reference ASR
accuracy is measured separately on all original utterances.
"""
import argparse,re,random
from pathlib import Path
from collections import Counter
from field19 import data,fingerprint,load,digest,save,letters
from record19 import load_run
from score17 import neutral,align

SIDES=dict(dev=('roomcheck19','webcheck19','head19','array19','pause19','brisk19','meeting19','net19'),
           third=('latestroom19','latestnet19','latestlive19'))
COUNT={'dev':45,'third':60}
PUBLIC=Path(__file__).resolve()
SEED=198411
ECHO=re.compile(r'([一-鿿]{2,8})[，,]?(?:[呃嗯][，,]?)?\1')
SINGLE=re.compile(r'([一-鿿])[，,]?\1')


def select(work,suite):
    banks={k:[] for k in ('multiple','filler','echo','single')}
    sources={}
    for name in SIDES[suite]:
        packet=load_run(work,name,'whole')
        heard=[p['heard'][0]for p in packet['rows']]
        clips=data(work,name)
        assert packet['source']==fingerprint([z['sha256'] for z in clips])
        sources[name]=dict(audio=packet['source'],inputs=fingerprint(heard))
        for j,(z,text) in enumerate(zip(clips,heard,strict=True)):
            if (not 11<=len(text)<=84 or not 1.6<=z['seconds']<=17.8 or
                    not re.fullmatch('[一-鿿，。！？、：；…0-9a-zA-Z ]+',text)):continue
            count=len(re.findall('[呃嗯]',text))
            echo=bool(ECHO.search(text))
            single=bool(SINGLE.search(text))
            if count>=2 or (count and (echo or single)):kind='multiple'
            elif count:kind='filler'
            elif echo:kind='echo'
            elif single:kind='single'
            else:continue
            banks[kind].append([name,j,z['sha256'],kind,text])
    rng=random.Random(SEED+int(suite=='third'))
    seen=set()
    placed=[]
    counts={}
    for kind,options in banks.items():
        rng.shuffle(options)
        chosen=[]
        for row in options:
            if row[2] in seen or letters(row[4])in seen:continue
            seen.add(row[2]);seen.add(letters(row[4]))
            chosen.append(row)
            if len(chosen)>=COUNT[suite]:break
        counts[kind]=[len(options),len(chosen)]
        placed.extend(chosen)
    rng.shuffle(placed)
    return placed,dict(sources=sources,counts=counts,order=fingerprint(placed),script=digest(PUBLIC))


def target(text,ops):
    """Only explicitly indexed deletions at a unique literal occurrence."""
    if not ops:return letters(text)
    x=letters(text)
    ranges=[]
    for mark in ops:
        before,word,after=mark.split('|')
        prefix,content,suffix=map(letters,(before,word,after))
        assert content and len(content)<=12 and not re.search('[0-9a-z]',content)
        u=prefix+content+suffix
        assert x.count(u)==1
        i=x.index(u)+len(prefix)
        ranges.append((i,i+len(content)))
    ranges.sort()
    assert all(a[1]<=b[0] for a,b in zip(ranges,ranges[1:]))
    for i,j in reversed(ranges):
        x=x[:i]+x[j:]
    assert .55*len(letters(text))<=len(x)<len(letters(text))
    return x


def labels(items,proof,notes):
    assert set(notes)==set(map(str,range(len(items))))
    edits=[]
    for i,(*_,text)in enumerate(items):
        try:
            y=target(text,notes[str(i)])
        except Exception as exc:raise ValueError('Check annotation '+str(i)) from exc
        edits.append(y)
    return edits,dict(**proof,notes=fingerprint(notes),outputs=fingerprint(edits),
                 keep=sum(y==letters(t[-1])for t,y in zip(items,edits)),n=len(edits),assistantOnly=True)


def score(items,edits,models):
    assert all(len(v)==len(items)for v in models.values())
    scores={}
    for k,v in models.items():
        stats={'all':Counter()}
        for (*_,group,t),out,answer in zip(items,v,edits,strict=True):
            raw=letters(t)
            y=letters(out)
            old=align(answer,raw)[0];new=align(answer,y)[0]
            hit=y==answer
            key='positive'if old else 'preserve'
            for subset in ('all',key,group):
                stats.setdefault(subset,Counter()).update(n=1,exact=int(hit),positive=int(old>0),
                     resolved=int(hit and old>0),changed=int(raw!=y),improved=int(new<old),
                     further=int(new>old),editDistance=new,initial=old,reference=len(answer))
        scores[k]=stats
    return scores


def main(a):
    work,suite=a.work,a.suite
    out=work/('flowtrial-'+suite)
    if suite=='third':
        assert a.lock and digest(PUBLIC)==load(a.lock)['evaluators'][PUBLIC.name]
    rows,proof=select(work,suite)
    if a.mode=='plan':
        out.mkdir(exist_ok=True)
        print(len(rows),proof['order'],proof['counts'])
        path=out/'plan.json'
        if not path.exists():save(path,dict(rows=rows,proof=proof))
        assert load(path)==dict(rows=rows,proof=proof)
    elif a.mode=='list':
        for n in range(a.first,min(len(rows),a.first+a.limit)):
            print(n,rows[n][-1])
    elif a.mode=='seal':
        assert load(out/'plan.json')==dict(rows=rows,proof=proof)
        y,key=labels(rows,proof,load(out/'notes.json'))
        locked=dict(record=key,answers=y)
        path=out/'manual.json'
        if not path.exists():save(path,locked)
        assert load(path)==locked
        print('sealed',len(y),key['keep'],digest(path))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    p.add_argument('suite',choices=list(SIDES))
    p.add_argument('mode',choices=['plan','list','seal'])
    p.add_argument('--first',type=int,default=0)
    p.add_argument('--limit',type=int,default=24)
    p.add_argument('--lock',type=Path)
    main(p.parse_args())
