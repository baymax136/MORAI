"""Contrastive examples for completing an interrupted idea and keeping a real change of subject."""
import hashlib,json,random,re
from collections import Counter
import numpy as np
from codec import BLANK,DELETE
from cadence import inputs,measure
from focus import clean
from judge import letters
from labels11 import EXTRA
from speech_pairs import speech,align_edits,label
from practice10 import generate9,cases,TOPIC,ENDINGS,STEM,REST,PAUSE
from samples import encode
from selfrepair import drop
SEED=415001


def conversations(work,audio):
    for key,r,kind,row,gaps in speech(work,audio):
        if key not in EXTRA:
            yield key,r,kind,row,gaps
    folder=work/'focus11'
    read=lambda name:json.loads((folder/(name+'.json')).read_text('utf8'))
    records=read('manifest')
    outputs={r['code']:r for r in read('asr')} if audio else {}
    if audio:
        assert set(outputs)==set(EXTRA)
    for r in records:
        key=r['code']
        spans=EXTRA[key]
        x=r['original']
        yield key,r,'addedEdit' if spans else 'addedKeep',label(x,spans),None
        if not audio:
            continue
        candidate=outputs[key]
        raw=(folder/(key+'.pcm')).read_bytes()
        assert hashlib.sha256(raw).hexdigest()==r['sha256']==candidate['sha256']
        y=candidate['segments'][0]['text']
        if not re.fullmatch('[一-鿿，。！？、； ]{4,120}',y):
            continue
        mapped=align_edits(x,spans,letters(y))
        if mapped is None:
            continue
        row=label(y,mapped)
        if not row:
            continue
        gaps=measure(np.frombuffer(raw,dtype='<i2'),[t[0] for t in row],[t[1] for t in row])
        yield key,r,'focusEdit' if mapped else 'focusKeep',row,gaps


SUBJ='我 你 他 她 我们 大家 他们 同事 老板 孩子 老师 同学 附近的居民 我同桌 亲戚 小朋友 家长'.split()
MOD='之前有 目前还在 最近在 平常都 刚才 一直都 已经 现在想 原先 可能会 想要 有时候也 其实很 当时就 一般会 本来是 准备 之前就 还是 也许'.split()
VERBS='知道 关心 发现 觉得 认为 表示 选择 听说 看到 比较 相信 理解 记得 同意 了解 期待 碰到 喜欢 认识 关注 找到 学习 完成 确认'.split()
NOUN='电脑 演出 作业 书本 亲人 同事 领导 街道 饮料 音乐 游戏 资料 宿舍 朋友 学校 工作 任务 专业 食物 电影 问题 故事 会议 广告 表演 公交车 工作室 机器人'.split()
PAIR=[('决定','打算'),('感觉','觉得'),('附近','周围'),('下礼拜','下周'),('平常','平时'),
      ('计划','准备'),('收到','拿到'),('考虑','想'),('最早','起初'),('明白','理解'),
      ('有点','有一点'),('现在','目前'),('一般','通常'),('地方','位置'),('在意','关心')]
UNITS='张 份 瓶 个 本 台 次 点 分钟 周 个月 年 组 岁 层 包'.split()


def augment(rng,n):
    p=rng.choice
    for _ in range(n):
        who,other=rng.sample(SUBJ,2)
        v,m,obj=p(VERBS),p(MOD),p(NOUN)
        t=p(['','那个时候','后来','所以','就是','但是','关于这件事','然后','其实','有时候','当时'])
        a=p(['','嗯','呃','就是','那个','嗯那个'])
        gap=p(['','','，','，','。','。','呃','啊','呃，'])
        tail=p(['','的情况','是怎么回事','的具体内容','的消息','的问题','的朋友','这件事情','特别有意思','看起来挺不错'])
        category=rng.randrange(12)
        if category<=2:
            # The head of an argument returns after an intervening qualifier.
            left,right=p([(who+v,who+m+v),(v,m+v),(v+obj,v+p(['那个','这个','最近的','之前的'])),
                          (v,who+m+v),(who+m,m+who),(who+v,m+who+v)])
            yield clean(t)+drop(a+left+gap)+clean(right+obj+tail+'。')
        elif category==3:
            early,new=p(PAIR)
            yield clean(t)+drop(who+early+gap)+clean(who+new+obj+tail+'。')
        elif category==4:
            # Aborted syllables and frame changes, sometimes in consecutive positions.
            prefix=p([who+m,t+who,who+v,p(['那个','一些','比较','特别','这种','然后','所以','比如说','包括','应该','可以'])])
            yield clean(p(['','我说','还有','刚才','对']))+drop(prefix+p(['',v[0],obj[0],a])+gap)+clean(prefix+v+obj+'。')
        elif category==5:
            # Numeric material is repeated exactly or this is a retention example.
            x=p(['两','三','五','十二','十一','二十','四十','十六','八','六'])+p(UNITS)
            short=x[:rng.randint(1,len(x))]
            yield clean(t+who+p(['等了','需要','今天买了','一共是']))+drop(short+gap)+clean(x+obj+tail)
        elif category==6:
            root=p([p(VERBS),p(NOUN),who+m,who+v,'然后','其实','所以','大家','可能','或者','尤其','可是'])
            yield clean(t)+drop(root+gap)+clean(root+p(['',v]))+drop(obj[0]+p(['','，']))+clean(obj+tail+'。')
        elif category==7:
            # Partial restart plus a second, changed prefix.
            x=who+v
            yield clean(t)+drop(x+gap+who+p(['','就','还是','呃','，']))+clean(who+m+v+obj+tail+'。')
        elif category==8:
            x=p(['可能','比如','所以','包括','就是','一般','这些','那些','如果','特别是','关于','而且'])
            yield clean(who+v)+drop(x+p(['啊','嗯','呃','那个','就是'])+gap)+clean(x+obj)
        elif category==9:
            yield clean(t+who+v+obj+'，'+other+m+v+obj+tail+'。')
        elif category==10:
            yield clean(p([who+v+obj+'。'+who+v+obj+'的'+p(NOUN)+tail,
                          who+v+obj+'，但'+who+'不'+v+obj+'的'+p(NOUN),
                          '如果'+who+v+obj+'，'+other+'才会'+v+obj,
                          who+v+obj+'，'+who+'也'+v+p(NOUN),
                          who+v+obj+'。'+who+v+obj+'是因为'+p(REST)]))
        else:
            yield clean(p([t+who+'要'+v+v+obj,'并不是'+who+v+obj+'，是'+other+v+obj,
                          t+who+'喜欢'+obj+'。'+other+'也喜欢'+obj,
                          '我想等他，等他的家人到了再进去。',t+who+v+obj+'和'+obj+'的'+p(NOUN),
                          who+'觉得'+obj+'很重要，'+other+'觉得'+obj+'很贵。']))


def mix(work,part,audio):
    dev=part=='dev'
    rng=random.Random(SEED+int(dev)+int(audio)*25)
    if not dev:
        for code,r,kind,row,gaps in conversations(work,audio):
            if not row:
                continue
            yield row,gaps,(code,r,kind)
            for _ in range(dict(retain=1,manual=10,mined=6,decodedEdit=16,decodedKeep=6,addedEdit=15,addedKeep=9,focusEdit=23,focusKeep=10)[kind]):
                extra=clean(rng.choice(TOPIC+STEM)+'，') if rng.random()<.6 else []
                extra2=clean(rng.choice(REST+ENDINGS)) if not extra or rng.random()<.3 else []
                piece=[list(t) for t in row]
                for i,t in enumerate(piece[:-1]):
                    if t[2]==DELETE and piece[i+1][2]==BLANK and rng.random()<.72:
                        t[1]=rng.choice(['','，','，','。'])
                yield extra+piece+extra2,None,None
    for row in augment(rng,1320 if dev else 8100 if audio else 14800):
        yield row,None,None
    for row in cases(rng,1220 if dev else 4100 if audio else 6200):
        if rng.random()<.26:
            for t in row:
                t[1]=''
        yield row,None,None
    for row in generate9(work,part,980 if dev else 5700 if audio else 7700,False):
        yield row,None,None


def dataset(work,parent,audio):
    chars=json.loads((parent/'model/generator.json').read_text('utf8'))['tokens']
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    seen=set()
    result=[]
    hashes={}
    count=Counter()
    ids={}
    voices=set()
    utterances=set()
    for part in ['dev','train']:
        rng=random.Random(SEED+int(part=='dev')+100*audio)
        rows=[]
        keys=set()
        for row,gaps,record in mix(work,part,audio):
            x=letters(''.join(t[0] for t in row))
            if not x or x in seen and gaps is None:
                continue
            data=encode(row,rng,vocab,chars)
            if data is None:
                continue
            y=letters(''.join(t[0] if t[2]==BLANK else '' if t[2]==DELETE else t[2] for t in row))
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
            seen.add(x)
            rows.append(data)
            keys.update(hashlib.sha256(z.encode()).hexdigest() for z in (x,y))
        if part=='dev':
            dev=keys
        hashes[part]=sorted(keys)
        result.append(rows)
    info=dict(counts=count,unique=len(ids),repairs=len(utterances),seconds=round(sum(ids.values()),3),
              speakers=sorted(voices),sources=hashlib.sha256(json.dumps(sorted(ids)).encode()).hexdigest())
    return *result,chars,hashes,info
