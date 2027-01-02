"""New training views. Only FLEURS train/dev, training speakers and generated turns."""
from collections import Counter,defaultdict
import json,gzip,random,re,hashlib
from lexicon12 import Entry
from practice12 import slot_data, dataset
from calibrate12 import paired
from judge import letters
from prompt13 import prompt,seam_prompt,supported
from fieldtalk import HELD

SEED=131620
PERSON='我 他 她 我们 大家 教练 店员 老板 阿姨 外婆 邻居 室友 助理 组长 朋友 同伴 家人 班长 司机 同学 客人 主编 大夫 经理'.split()
OBJECT='材料 笔记 旅行 路线 方法 细节 配件 报告 球队 行程 小说 海报 书包 房间 课程 方案 票价 饭店 电影 画面 故事 练习 日程 地址 演出 地点 请求 账单 问题 设备 礼物'.split()
ACT='看到 尝试 打听 关注 收到 找到 了解 整理 发现 讨论 考虑 准备 调整 选择 想到 看过 记得 确认'.split()
HES='准备 打算 想要 想 计划 可能要 决定 希望 还想 原来想 本来想 还是想 原本打算 正准备 想先'.split()
WHEN='今天 之前 本来 一直 也 昨天 已经 刚才 还 原来 以前 其实 后来 不是 最近 后天'.split()

def joins(rng,n):
    p=rng.choice
    for k in range(n):
        who,other=rng.sample(PERSON,2)
        a,b=rng.sample(ACT,2)
        x,y=rng.sample(OBJECT,2)
        start=p(['','刚刚','昨天','那天','明天','到时候','当时','下午','上周','现在'])+who
        modal,modal2=rng.sample(HES,2)
        phrase=start+a
        finish=p(['的事情','的问题','的情况','的安排','的原因','','了','的变化','的要求'])
        full=phrase+x
        good=[
           (start+modal,start+modal2+a+x+finish),
           (phrase,start+p(WHEN[:6])+a+x+finish),
           (start+modal+'去',start+modal2+'去'+a+x),
           (phrase,phrase+x+finish),(start+'应该在',start+'可能在'+x+'里'),
           ('听说'+start,'听说'+p(WHEN[:6])+start+a+x),
           (start+'把',start+'先把'+x+'放下'),
           (p(['那个','关于','其实'])+x,'关于'+x+'的事'+who+'比较关心'),
           (start+'刚刚',start+p(WHEN[:6])+a+x),
           (phrase+'这个',phrase+'那个'+x),
           (start+'有点',start+'稍微有点累了'),
           (full[:len(phrase)+1],full+finish)]
        bad=[
          (full,full+'吗'),(full,full+'以后就回家了'),(full,full+'的同事来了'),
          (full,full+'是因为'+other+a+y),(full,phrase+y),
          (full+'了',other+a+x+'了'),(phrase,other+a+x),
          (start+modal,start+'不'+modal+a+x),(full,full+'的前提是'+y),
          (start+'知道',start+'知道你要说什么'),(full,start+p(WHEN)+b+y),
          (start+'去'+x,start+'去'+x+'附近的公园'),
          (phrase+'了',phrase+'了'+x),(full,full+'才能'+b+y),
          (start+'同意',start+'同意'+other+'的意见'),
          (full,start+'还'+b+x),(phrase,start+a+'过吗'),
          (start+'要'+x,start+'要'+y)]
        positive=k%2==0
        a,b=p(good if positive else bad)
        yield a,b,positive,rng.choice([110,260,465,730,880,1240,1510,1820])

def speech(work,dev):
    for line in (work/'mt5'/('dev.tsv' if dev else 'train.tsv')).read_text('utf8').splitlines():
        yield line.split('\t')[2]
    if not dev:
        for i in range(3):
            for row in json.loads((work/f'live{i}/pool.json').read_text('utf8')).values():
                if row['speaker'] not in HELD:
                    yield row['original']

def suggestions(work,rng,dev):
    db=json.loads(gzip.decompress((work/'readings.gz').read_bytes()))
    words=db['words']
    p={k:v.split(',')[0] for k,v in db['phones'].items()}
    buckets=defaultdict(list)
    for word in sorted(words,key=words.get,reverse=True):
        buckets[tuple(p.get(c) for c in word)].append(word)
    corpus=list(speech(work,dev))
    rng.shuffle(corpus)
    # Same surface, reversed proposal and matched no-op controls. Keep the negative when
    # a reading exists but the source fits a different context.
    for s in corpus:
        if not 6<=len(s)<=74:continue
        places=[(i,i+n) for n in (2,3,4) for i in range(len(s)-n+1) if s[i:i+n] in words]
        rng.shuffle(places)
        for i,j in places[:3]:
            y=s[i:j]
            hom=buckets[tuple(p.get(c) for c in y)]
            others=[z for z in hom if z!=y]
            if others and rng.random()<.72:
                x=rng.choice(others[:5])
            else:
                m=rng.randrange(len(y))
                chars=[z for z in buckets[(p.get(y[m]),)][:15] if z!=y[m]]
                if not chars:continue
                x=y[:m]+rng.choice(chars)+y[m+1:]
            left,right=s[max(0,i-13):i],s[j:j+13]
            cue=rng.choice(['音近','词组','复听','邻词','词组','复听'])
            yield x,y,left+x+right,cue,True
            yield y,x,left+y+right,cue,False
            if rng.random()<.16:
                yield x,y,'这个词就是'+x+'的意思',cue,False

def prepare(work,parent,adapt=False):
    # Anchor the model with the previous interface, including sound-derived pauses.
    _,_,_,historical,_=dataset(work,parent,False)
    (work/'language-hashes.json').write_text(json.dumps(historical),'utf8')
    dev,train,chars,registry,stats=paired(work,parent,True)
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    released=set(registry['train'])|set(historical['train'])
    blocked=set(registry['dev'])|set(historical['dev'])
    counts=Counter()
    directions=set()
    if adapt:
        words=json.loads(gzip.decompress((work/'runtime.gz').read_bytes()))['words']
        pool=[k for k in sorted(words) if 2<=len(k)<=4 and words[k]>=6]
        past=json.loads((work/'phonetic-hashes.json').read_text('utf8'))
        blocked.update(past['dev'])
        released.update(past['train'])
    for part,rows in [('dev',dev),('train',train)]:
        validate=part=='dev'
        rng=random.Random(SEED+validate)
        extra=set()
        seen=set()
        # Reasonably priced replay of old labels. Retain the full evaluation partition.
        if not validate:
            rows[:]=rng.sample(rows, min(36500,len(rows)))
        def add(src,dst,context,tag,positive,features,answer):
            key=src,dst,context,tag
            hashes={hashlib.sha256(letters(z).encode()).hexdigest() for z in (context,answer)}
            if key in seen or hashes&(released if validate else blocked):
                return
            seen.add(key)
            extra.update(hashes)
            sample=features,[0],[0],[0],[0]*len(features[0])
            if positive:
                sample=slot_data(sample,0,Entry(src,dst,(),()),chars)
                if tag!='turn' and not validate: directions.add((src,dst))
            rows.append(sample)
            counts[part+'-'+tag+('-yes' if positive else '-no')]+=1
        if adapt:
            # Wider range of objects and paraphrased heads, with matched complete turns.
            more=random.Random(25262+validate)
            for z in range(900 if validate else 9200):
                who=more.choice(PERSON)
                x,y=more.sample(pool,2)
                q,u=more.sample(HES,2)
                v=more.choice(ACT)
                delay=more.randrange(110,2090)
                head=who+q
                a,b,t=more.choice([
                    (head,who+u+v+x,True),(head+'去',who+u+'去'+v+x,True),
                    (who+v,who+more.choice(['原本','之前','也','其实','刚才'])+v+x,True),
                    ('那家'+x,'那家新开的'+x+'就在附近',True),
                    (who+'说',who+'当时说'+y+'还不错',True),
                    (head+x,who+u+y,False),(who+v+x,who+v+x+'的原因是什么',False),
                    (who+v+x,who+v+x+'附近的商店',False),(who+v+x,who+v+x+'吗',False),
                    (head,who+'不'+u+v+x,False)])
                add(a,a,a+'，'+b,'turn',t,seam_prompt(a,b,delay,vocab),b if t else a+b)
        for a,b,t,gap in joins(rng,1750 if validate else 14600):
            add(a,a,a+'，'+b,'turn',t,seam_prompt(a,b,gap,vocab),b if t else a+b)
        for x,y,s,kind,t in suggestions(work,rng,validate):
            if adapt:kind=supported(kind,x,y,words)
            add(x,y,s,'sound',t,prompt(x,y,s,kind,vocab),s.replace(x,y,1) if t else s)
        if validate:
            blocked.update(extra)
        registry[part]=sorted(set(registry[part])|extra)
    (work/('context-directions.json' if adapt else 'directions.json')).write_text(json.dumps(sorted(directions),ensure_ascii=False),'utf8')
    stats.update(extended=counts,distinctTargets=len(directions))
    return dev,train,chars,registry,stats
