"""Span-conditioned editing. Keep the generator, train a bounded repair action."""
import hashlib, json, random, re
from collections import Counter
from codec import BLANK, DELETE
from judge import letters
from lexicon12 import ENTRIES, ACTION
from practice11 import mix, SUBJ, MOD, VERBS, NOUN
from samples import encode
from focus import clean
from cadence import inputs

SEED=511207
FRONT='刚才 这次 其实 今天 同时 后来 最近 听说 那么 本来 现在 目前 所以 好像 这边 据说 那边 刚刚 当时 关于 顺便 明天 重新 需要'.split()
BACK='了 吗 呢 好了 没有问题 是怎么回事 必须注意 也很重要 还没有结束 有点麻烦 要单独处理 看起来正常 需要进一步检查 '.split()


def carrier(rng,entry,good):
    p=rng.choice
    cue=p(entry.cues if good else entry.blocks)
    first=p(['','','',p(FRONT),p(SUBJ)+p(MOD),p(FRONT)+p(SUBJ),p(SUBJ)+'发现'])
    glue=p(['','','','的','有','需要','进行','里面的','相关的','出现了','应该','可以','需要先','支持','，','，这个','一直','出现','会','已经'])
    left=p(['','先','看看','检查','处理','可以','新的','关于','注意','请看','想了解','这个','如何','正在','请帮忙看下','查看一下','之前的','调整'])
    last=p(['','。','？',p(BACK)+'。','，'+p(SUBJ)+p(VERBS)+p(NOUN)+'。'])
    if rng.random()<.55:
        return first+left+cue+glue,last
    return first+left,glue+cue+last


def contrast(work,part,audio):
    rng=random.Random(SEED+41*audio+(part=='dev'))
    p=rng.choice
    # Use the existing training text for natural left/right context.
    for line in (work/'mt5'/(part+'.tsv')).read_text('utf8').splitlines():
        s=line.split('\t')[2]
        if len(s)>96:continue
        possible=[e for e in ENTRIES if e.target in s and not any(z in s for z in e.blocks)]
        if possible:
            e=p(possible)
            start,_,end=s.partition(e.target)
            yield start,e,end,'corpusEdit'
            yield s,None,'','corpusKeep'
    for e in ENTRIES:
        for _ in range(7 if part=='dev' else 72 if audio else 110):
            good=rng.random()<.64
            left,right=carrier(rng,e,good)
            if good and rng.random()<.73:
                yield left,e,right,'slot'
            else:
                yield left+(e.target if good else e.source)+right,None,'','otherSense'
    for _ in range(410 if part=='dev' else 2600 if audio else 3800):
        item=p(ENTRIES)
        who,other=rng.sample(SUBJ,2)
        topic=p(NOUN)
        action=p(VERBS)
        s=who+p(['','还','也','刚才','已经','一直'])+action
        # Parallel structures, quotations, turn-taking and conditional repetition.
        x=p([s+'。'+s+'吗？',s+topic+'，'+s+topic+'是因为'+other+action+'。',
             s+topic+'，'+other+'也'+action+topic+'。',s+topic+'和'+topic+'的情况。',
             '如果'+s+'，'+s+'就要承担责任。','他说'+s+'，我说'+s+'。',
             s+topic+'，但是'+who+'并不'+action+topic+'的事情。',
             '是'+item.source+'还是'+item.target+'？','请把'+item.source+'保留在'+topic+'里。',
             p(FRONT)+who+'慢慢想想'+topic,s+'，'+s+'的条件是'+p(NOUN),
             who+'想看看'+topic+'，'+other+'也想看看'+topic+'。'])
        yield x,None,'','intentKeep'


def examples(work,part,audio):
    # Always keep the real supervised turns ahead of generated examples in deduplication.
    for row,gaps,record in mix(work,part,audio):
        yield row,gaps,record,None,None
    for left,edit,right,tag in contrast(work,part,audio):
        if edit:
            prefix=clean(left)
            row=prefix+clean(edit.source)+clean(right)
            yield row,None,None,(len(prefix),edit),tag
        else:
            yield clean(left),None,None,None,tag


def slot_data(data,idx,edit,chars):
    # Predict start, end, two reserved symbols, EOS. The auxiliary branch has
    # to locate the rewrite even if the desired word is not in the vocabulary.
    x,_,_,_,y=data
    end=idx+len(edit.source)
    y[idx:end]=[2]*len(edit.source)
    assert len(y)==len(x[0]) and idx<end
    out=[len(chars)+idx,len(chars)+end-1,*[chars[c] for c in ACTION]]
    return x,[0]+out,[0,1,2,0,0],out+[0],y


def dataset(work,parent,audio):
    chars=json.loads((parent/'model/generator.json').read_text('utf8'))['tokens']
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    seen=set()
    result=[]
    hashes={}
    count=Counter()
    ctx=Counter()
    ids={}
    voices=set()
    utterances=set()
    for part in ['dev','train']:
        rng=random.Random(SEED+int(part=='dev')+100*audio)
        rows=[]
        keys=set()
        for row,gaps,record,slot,tag in examples(work,part,audio):
            x=letters(''.join(t[0] for t in row))
            if not x or x in seen and gaps is None:
                continue
            data=encode(row,rng,vocab,chars)
            if data is None:
                continue
            y=letters(''.join(t[0] if t[2]==BLANK else '' if t[2]==DELETE else t[2] for t in row))
            if slot:
                i,e=slot
                data=slot_data(data,i,e,chars)
                y=letters(''.join(t[0] for t in row[:i])+e.target+''.join(t[0] for t in row[i+len(e.source):]))
            if not y or part=='train' and any(hashlib.sha256(z.encode()).hexdigest() in dev for z in (x,y)):
                continue
            if gaps is not None:
                data=(inputs([t[0] for t in row],[t[1] for t in row],gaps,vocab),*data[1:])
            if record is not None:
                code,r,kind=record
                count[kind]+=1
                ids[code]=r['seconds']
                voices.add(r['speaker'])
                if x!=y:
                    utterances.add(code)
            if tag:
                ctx[part+'-'+tag]+=1
            seen.add(x)
            rows.append(data)
            keys.update(hashlib.sha256(z.encode()).hexdigest() for z in (x,y))
        if part=='dev':
            dev=keys
        hashes[part]=sorted(keys)
        result.append(rows)
    info=dict(contrast=ctx,counts=count,unique=len(ids),repairs=len(utterances),seconds=round(sum(ids.values()),3),
              speakers=sorted(voices),sources=hashlib.sha256(json.dumps(sorted(ids)).encode()).hexdigest())
    return *result,chars,hashes,info
