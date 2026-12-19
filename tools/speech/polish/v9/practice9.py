"""Natural disfluencies plus matched controls. Never fit on a benchmark or a user's speech."""
from hashlib import sha256
from random import Random
import json

from clause6 import aligned
from codec import DELETE, BLANK
from focus import clean
from judge import letters
from practice8 import generate, exchange, preserve
from restarts import clauses
from samples import encode, context
from selfrepair import drop

SEED=904815
PRON='我你他她咱这那它也还得但就又去在把可说是能因如要有于想到给从会所以对为用'
CONNECT='其实 本来 然后 我想 反正 像是 要是 因为 你看 但是 这样 就是 也许 可能 我也 所以 一般 还有 之前 这个 那些 如果 需要 那么 现在 应该 当时 觉得'.split()
PAUSE=['','','','','，','，','，','。']
HES=['嗯','呃','额','呃那个','啊','嗯就是','嗯那个','怎么说呢','这个','那个','就是','啊那个','呃就是']
STEM='平常放学我 我是说我们 当时那边 我还以为你 然后他们 好像主要还是 我们那时候 我自己最近 她在学校的时候 在我们家 如果有时间 以前我们班 反正我觉得 就像你刚才说的 还有的人 每次碰到这件事 平时大家 有人问我 有意思的是 那个地方 我读书那会儿 刚才跟朋友聊到 有些人真的 我看了一下 你说他们 我上班的时候 我猜他可能 我跟同学 经常有人 其实我自己'.split()
REST='也挺喜欢去那边逛街 一起跑到山上看日出 比较喜欢听轻音乐 每天都起得很早 也很难想清楚这个问题 会在附近聊天 可能还需要重新安排 还真的没有想过这个问题 大家都能用得上 以前觉得这件事很难 没那么多机会出去玩 已经开始准备考试了 后面才发现自己弄错了 就没有再提这件事 说实话我也不太清楚 讲起来特别的有意思 跟那边的环境有关系 还是更习惯家里的口味 看到有人在旁边排队 觉得可以先试试看 可能突然就不想做了'.split()
INTENT='真的 很好 非常 确实 当然 好的 那个 别急 不行 不是 不要 没有 没事 好好 稍等 等一下 可以 对对 哦 是是 小心 快点 很快 太棒了 好吃 重要 我懂 明白 是的 好吧 不不 再见 哈哈 哎呀'.split()
LEX='刚刚 常常 好好 姐姐 嘿嘿 哈哈 听听 说说 人人 家家 爷爷 等等 妈妈 有时 想想 看看 慢慢 弟弟 试试 差点 点点 偏偏 天天 往往 轻轻 明明 爸爸 回回 悄悄'.split()


def interrupted(r,pool):
    p=r.choice
    line=p(STEM)+p(REST) if r.random()<.56 else p(pool)
    line=line[:66]
    j=r.randrange(max(1,len(line)-4))
    while j>0 and line[j] in '的了呢啊吧':
        j-=1
    left,rest=line[:j],line[j:]
    n=r.randint(1,min(9,max(1,len(rest)-2)))
    style=r.randrange(12)
    if style<3:
        head=p(PRON)
        if style==2 and rest[0] in PRON:
            head,rest=rest[0],rest[1:]
        return clean(left)+drop((head+p(PAUSE))*p([1,1,1,2]))+clean(head+rest)
    if style<5:
        head=p(CONNECT)
        return clean(left)+drop(head+p(PAUSE)+p(['','',p(HES)]))+clean(head+rest)
    head=rest[:n]
    gap=p(PAUSE)
    if style==5:
        k=r.randint(1,n)
        early=head[:k]+gap+head+gap
    elif style==6:
        early=head+p(HES)+gap
    elif style==7:
        early=head+gap+p(HES)+gap+head[:r.randint(1,n)]+gap
    elif style==8:
        early=head+p(['个','有','在','想','给','一下','可能','这个','了','的','来','如果','然后','那'])+gap
    elif style==9 and n>=4:
        early=head[:-1]+p('之这有先就去在开了他是的')+gap
    elif style==10:
        early=p(['呃','嗯那个','呃那个','呃就是'])+gap
    else:
        early=head+gap
    return clean(left)+drop(early)+clean(rest+p(['。','','，你想想看。']))


def retain(r,pool):
    p=r.choice
    a,b=p(STEM),p(REST)
    who=p(['我','她','我们','他们','你','小李','你们'])
    obj=p(['朋友','司机','负责人','经理','客户','家长','老师','同学','姐姐','前台'])
    verb=p(['等','陪','负责','去看','正在接','正在找','去问','请','问了','认识'])
    word=p(INTENT)
    gap=p(PAUSE)
    x=p([a+p(LEX)+b, word+gap+word+'，'+b, a+word+'，'+word+'，'+b,
        '我说的就是'+word+'，'+word+'就是我的回答。',
        who+verb+obj+'，'+who+verb+obj+'的'+p(['家人','同事','朋友','人','工作'])+'还没到。',
        a+'，'+a+p(['的意思就是','是因为','也可以','的原因是','的话','的朋友'])+b,
        '不是'+a+'，是'+a+'的同事。',who+'觉得'+b+'，'+who+'觉得'+p(REST)+'。',
        '刚才那个人说'+word+'，你说'+word+'是什么意思？',
        '我说我'+p(REST)+'，他说他'+b, '我不想'+b+'，但我还得'+b,
        '请留下'+p(['原话','这句话','这个名字'])+'，'+p(pool),p(pool)])
    return clean(x)


def generate9(work,part,count,stage):
    r=Random(SEED+int(part=='dev')+int(stage)*11)
    pool=clauses(work/'mt5'/(part+'.tsv'))
    if stage:
        for row in aligned(work,part):
            yield row
            if part=='train':
                for _ in range(12):
                    added=clean(r.choice(STEM)+r.choice(PAUSE))
                    yield (added+row if r.random()<.6 else row+added)
    for _ in range(count):
        x=r.random()
        row=(interrupted(r,pool) if x<.52 else retain(r,pool) if x<.77 else
             exchange(r) if x<.89 else context(r) if x<.955 else preserve(r,pool))
        if r.random()<.24:
            more=clean(r.choice(pool)+'。')
            row=more+row if r.random()<.5 else row+more
        if r.random()<.25:
            for t in row:
                t[1]=''
        yield row
    yield from generate(work,part,SEED+int(stage)*111+int(part=='dev'),count//3,False)


def dataset(work,parent,speech_stage):
    chars=json.loads((parent/'model/generator.json').read_text('utf8'))['tokens']
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    seen=set()
    result=[]
    hashes={}
    for part,n in [('dev',1400),('train',8200 if speech_stage else 17500)]:
        seed=SEED+int(part=='dev')+100*speech_stage
        rng=Random(seed)
        rows=[]
        keys=set()
        for row in generate9(work,part,n,speech_stage):
            label=letters(''.join(t[0] for t in row))
            if not label or label in seen:
                continue
            data=encode(row,rng,vocab,chars)
            if data is None:
                continue
            seen.add(label)
            rows.append(data)
            for text in [label,letters(''.join(t[0] if t[2]==BLANK else '' if t[2]==DELETE else t[2] for t in row))]:
                keys.add(sha256(text.encode('utf8')).hexdigest())
        hashes[part]=sorted(keys)
        result.append(rows)
    return *result,chars,hashes
