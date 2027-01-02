"""Mix mined speech repairs with controlled negatives and changes of mind."""
from collections import Counter
import hashlib,json,random,re
from codec import BLANK,DELETE
from cadence import inputs
from focus import clean
from judge import letters
from practice9 import generate9,STEM,REST,PAUSE
from samples import encode
from selfrepair import drop
from speech_pairs import speech

SEED=104637
TOPIC='我想问一下 我刚才在考虑 那时候我们其实 我记得他们 主要还是想 你刚才提到 如果改天去 他一般到了 说起这个事情 大家刚开始 我这段时间 每次过来的时候 她跟我提过 我家楼下的 那边的人都 我们平常周末 我朋友经常 他们每天下午 这种情况下我 自从搬到这里 前几天路上 刚收到的消息 但是那个时候 以前每个星期'.split()
ENDINGS='可能还会再去一趟 出门的时候遇到了朋友 要不要再买点水果 一起讨论下次的安排 发现窗子一直没有关 得先看看现在的情况 参加志愿者的活动 有好多人都过来帮忙 准备住到隔壁那栋楼里 都挺愿意接受这个安排 还是有很多事情要处理 是怎么理解这句话的 有些事情讲不清楚 先把需要的资料放在桌上 跟我打个招呼 给大家讲了一遍'.split()
REVISIONS=[
 ('展览安排在','周二 周五 周三 周一 下周六 周四 周日','安排在 改到 挪到 定在'),
 ('出门时间定在','上午九点 下午四点 中午十二点 晚上八点 早上七点','定在 改到 约在'),
 ('等候时间调到','五分钟 三分钟 十分钟 八分钟 四分钟','调到 改成 调成'),
 ('车票订','两张 三张 四张 一张','订 改成 改订'),
 ('背景换成','红色 杏色 白色 浅蓝色 灰色 黑色 黄色 紫色','改用 换成 选 改成'),
 ('果汁我想喝','橙汁 苹果汁 葡萄汁 柠檬水 西瓜汁','改喝 喝 换成'),
 ('东西放在','卧室 大门口 车里 柜子上 床边 书房','放在 放到 移到'),
 ('回家的时候坐','公交车 火车 大巴 飞机 高铁 地铁','换乘 改坐 坐'),
]
CUES=['，不对，','，我说错了，','，说错了，','，哦不，','，口误，','，更正一下，','，不对不对，','，我是说，','，不对，应该是']
VARIANTS=[('我当时','当时我'),('其实我','我'),('那个时候','那时候'),('这边的','这边那个'),
          ('本来是想','本来想'),('我们当时','我们那时候'),('平常','平时'),('我家里','我家'),
          ('我刚才说','刚刚我说'),('上一次','上次'),('我自己','我'),('那会儿','那个时候'),
          ('已经在','在'),('他经常会','他经常'),('可能是','可能'),('其实是','是')]


def cases(rng,n):
    p=rng.choice
    for _ in range(n):
        x=p(TOPIC)
        y=p(ENDINGS)
        i=rng.randrange(10)
        gap=p(PAUSE)
        if i<3:
            s,t=p(VARIANTS)
            j=rng.randint(0,len(x))
            a,b=x[:j]+s+x[j:],x[:j]+t+x[j:]
            k=rng.randrange(0,3)
            yield drop(a+y[:k]+gap)+clean(b+y)
        elif i<5:
            l=rng.randint(2,len(x))
            head=x[:l]
            yield drop(p(['',head[:rng.randint(1,l)]+gap])+head+p(['呃','那个','嗯','在','要','的','就','是','啊',''])+gap)+clean(x+y)
        elif i<8:
            title,choices,verbs=p(REVISIONS)
            a,b,c=rng.sample(choices.split(),3)
            if rng.random()<.25:
                yield clean(title+a+p(['，如果不对就换成','，另外一组改成','，不对吗？我听说是','，不是','，还是','，如果时间不够再改到'])+b+'。')
                continue
            verb=p(verbs.split())
            middle=p(CUES)+p(['',p(verbs.split())])+b if rng.random()<.75 else ''
            cue=p(CUES)
            if rng.random()<.35:
                yield clean(title)+drop(a+middle+cue)+clean(c+'。')
            else:
                start=title[:-len(next(v for v in ('安排在','定在','调到','换成','放在','订','喝','坐') if title.endswith(v)))]
                yield clean(start)+drop(title[len(start):]+a+middle+cue)+clean(verb+c+'。')
        else:
            a=p(['我在等他','我们在找她','他最近出差','他们在外地','他们想去上海','我很喜欢看书','今天非常热','我昨天去过','同学要回家','这件事很重要'])
            yield clean(p([x+y,a+'。'+a+p(['的朋友','的消息','的时候','的原因','，所以','，但是','的计划'])+y+'。',x+'。'+x+'那是因为'+y,'他说'+x+'，她说'+x+y]))


def mix(work,part,audio):
    dev=part=='dev'
    rng=random.Random(SEED+int(dev)+int(audio)*25)
    if not dev:
        for code,r,kind,row,gaps in speech(work,audio):
            if not row:
                continue
            yield row,gaps,(code,r,kind)
            for _ in range(dict(retain=1,manual=10,mined=6,decodedEdit=16,decodedKeep=6)[kind]):
                extra=clean(rng.choice(TOPIC+STEM)+'，') if rng.random()<.6 else []
                extra2=clean(rng.choice(REST+ENDINGS)) if not extra or rng.random()<.3 else []
                piece=[list(t) for t in row]
                for i,t in enumerate(piece[:-1]):
                    if t[2]==DELETE and piece[i+1][2]==BLANK and rng.random()<.72:
                        t[1]=rng.choice(['','，','，','。'])
                yield extra+piece+extra2,None,None
    for row in cases(rng,1220 if dev else 7300 if audio else 10800):
        if rng.random()<.26:
            for t in row:
                t[1]=''
        yield row,None,None
    for row in generate9(work,part,980 if dev else 7300 if audio else 11200,False):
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
