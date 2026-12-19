"""Selective span verification and real recognition errors for the compact pointer editor."""
import hashlib,json,random,re
from collections import Counter
from difflib import SequenceMatcher
from lexicon12 import Entry
from practice12 import slot_data
from judge import letters
from practice13 import prepare as replay, PERSON, WHEN
from prompt13 import prompt
from phonetic13 import Index,PARTICLES, fixed, HAN
from fieldtalk import HELD
from senses14 import PAIRS,tag,held
from focus import clean
from samples import encode
from codec import DELETE

SEED=141218
IGNORE=set('他的她它啊嗯呃呢哦啥吧那这个啦你我您也吗得地了是就会能呀在么着都又和很')
def h(s):return hashlib.sha256(letters(s).encode()).hexdigest()
def read(path):return json.loads(path.read_text('utf8'))
def examples(dev):
    rng=random.Random(SEED+dev)
    p=rng.choice
    for a,targets in PAIRS.items():
        for b,source,target in targets:
            if held(a,b):continue
            for i in range(18 if dev else 214):
                mode=i%6
                cue=p(target if mode<3 else source)
                l=p(['','今天','刚才','注意','去年','当时','可能','这些','请看','后来','上次','据说','有关','请核对','听到','手里','原先','附近','正在','这项',p(PERSON),p(WHEN)])
                r=p(['','了','在哪儿','怎么样','的情况','的事情','的报道','是不是','已经','还需要研究','的问题','有没有变化','也很重要','吗','就好','是怎么回事','已经确定','引起关注'])
                middle=p(['','的','有','有关的','涉及','以及','需要','发现','，','出现了','提到','这个','里面的','其中的','要去','后来','之前','去找','和','刚才的','好像'])
                if mode==4:cue=p(['',p(PERSON),'这边','昨天','大家','当时','原来','今天'])
                if mode==5:
                    if i%4==1:l+='原话是'
                    else:r=p(target)+r
                if rng.random()<.5:l+=cue+middle
                else:r=middle+cue+r
                kind=tag(l,r,a,b,source,target)
                if kind=='辨义相合' and mode>=3:continue
                yield l,a,r,b,kind,mode<3 and kind=='辨义相合'

def pairs(work,book):
    for k in ['live0','live1','live2','focus11','mine0','mine1','mine2']+(['read-train'] if book else []):
        folder=work/k
        table=read(folder/'manifest.json')
        asr=sum((read(folder/('asr'+suffix+'.json')) for suffix in (('0','1') if k=='read-train' else ('',))),[])
        outputs={v['code']:v for v in asr}
        assert len(table)==len(outputs)
        for r in table:
            if r.get('speaker') in HELD:continue
            q=outputs[r['code']]
            assert r['sha256']==q['sha256']==hashlib.sha256((folder/(r['code']+'.pcm')).read_bytes()).hexdigest()
            yield k,r,letters(q['segments'][0]['text']),letters(r['original'])

def align(x,y,index):
    """Extract local substitutions with intact context. Do not infer names, numbers or pronouns."""
    if not 5<=len(x)<=86 or not HAN.fullmatch(x):return
    matcher=SequenceMatcher(None,x,y,autojunk=False)
    if matcher.ratio()<.64:return
    for op,i,j,l,k in matcher.get_opcodes():
        if op!='replace' or not 1<=j-i==k-l<=4:continue
        before,after=x[i:j],y[l:k]
        if set(before+after)&IGNORE or fixed(before) or fixed(after) or index.distance(before,after)>1:continue
        if len(before)==1:
            # Attach a common anchor to the substitution when available.
            if j<len(x) and k<len(y) and x[j]==y[k] and after+x[j] in index.words:j+=1;k+=1
            elif i>0 and l>0 and x[i-1]==y[l-1] and x[i-1]+after in index.words:i-=1;l-=1
        yield x[:i],x[i:j],x[j:],y[l:k]

def prepare(work,parent,book):
    # Rebuild the 1.3 training population with its released word index, no evaluation outputs.
    if not (work/'phonetic-hashes.json').exists():
        hist=replay(work,parent,False)[3]
        (work/'phonetic-hashes.json').write_text(json.dumps(hist),'utf8')
    dev,train,chars,registry,stats=replay(work,parent,True)
    vocab=read(parent/'model/vocab.json')['vocab']
    index=Index(work/'runtime.gz')
    extra=Counter()
    forbidden=set(registry['dev'])
    released=set(registry['train'])
    if book:
        # Stage one already used these strings. The second stage must keep their split.
        earlier=read(work/'meaning-hashes.json')
        forbidden.update(earlier['dev'])
        released.update(earlier['train'])
        assert not forbidden&released
    rng=random.Random(SEED+book)
    train[:]=rng.sample(train,36500 if book else 46200)
    directions=set()
    clips={}
    # Preserve actual recordings for the training split. Never label the unknown portion of a substitution.
    for part,rows in [('dev',dev),('train',train)]:
        seen=set()
        validate=part=='dev'
        def add(l,x,r,y,cue,yes,origin):
            context=l+x+r
            hashes={h(context),h(l+y+r)}
            if hashes&(released if validate else forbidden):return
            key=(l,x,r,y,cue)
            if key in seen:return
            seen.add(key)
            (forbidden if validate else released).update(hashes)
            features=prompt(x,y,l[-16:]+x+r[:16],cue,vocab)
            sample=features,[0],[0],[0],[0]*len(features[0])
            if yes:
                sample=slot_data(sample,0,Entry(x,y,(),()),chars)
                if not validate:directions.add((x,y))
            rows.append(sample)
            extra[part+origin+('Accept' if yes else 'Keep')]+=1
        for l,x,r,y,kind,yes in examples(validate):add(l,x,r,y,kind,yes,'Sense')
        # Ordinary homophones and authentic error counterexamples have the same prompt schema.
        from practice13 import suggestions
        for i,(x,y,s,_,yes) in enumerate(suggestions(work,rng,validate)):
            if i>=(800 if validate else 7200):break
            l,_,r=s.partition(x)
            if fixed(x) or fixed(y):continue
            add(l,x,r,y,'听写'+('有词' if x in index.words else '生词'),yes,'Sound')
        if validate:continue
        for k,row,x,y in pairs(work,book):
            if row['sha256'] in clips:continue
            if {h(x),h(y)}&forbidden:continue
            clips[row['sha256']]=row['code']
            released.update((h(x),h(y)))
            extra['pairedRead' if k=='read-train' else 'pairedSpoken']+=1
            if x!=y:extra['differentDraft']+=1
            changed=list(align(x,y,index))
            if changed:extra['reliableLexicalClips']+=1
            for l,a,r,b in changed:
                for m,n in ((16,16),(8,8),(10,4),(6,14),(4,6)):
                    for s,t,yes in [(a,b,True),(b,a,False)]:
                        add(l[-m:],s,r[:n],t,'听写'+('有词' if s in index.words else '生词'),yes,'Real')
            # Use aligned real hesitations plus clean ASR turns as replay for ordinary span deletion.
            if not 5<=len(x)<=76 or not HAN.fullmatch(x):continue
            tokens=clean(x)
            marked=False
            for m in re.finditer(r'(?:^|(?<=然后)|(?<=我觉得)|(?<=就是))(?:嗯+|呃+)(?=[^嗯呃])',x):
                if len(x)-m.end()<4:continue
                for j in range(*m.span()):tokens[j][2]=DELETE
                marked=True
            if marked or x==y and not re.search(r'(.{1,5})\1|[呃嗯]',x):
                sample=encode(tokens,rng,vocab,chars)
                if sample is not None:
                    rows.extend([sample]*(4 if marked else 1))
                    extra['turnsWithFillers' if marked else 'controlTurns']+=1
    assert not forbidden&released
    out='paired' if book else 'meaning'
    (work/(out+'-clips.json')).write_text(json.dumps(clips),'utf8')
    (work/(out+'-directions.json')).write_text(json.dumps(sorted(directions),ensure_ascii=False),'utf8')
    stats.update(supervision=extra,heldFamilies=sum(held(a,b) for a,g in PAIRS.items() for b,*_ in g)//2,
                 audioSet=hashlib.sha256(json.dumps(sorted(clips)).encode()).hexdigest())
    return dev,train,chars,dict(train=sorted(released),dev=sorted(forbidden)),stats
