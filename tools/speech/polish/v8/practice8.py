"""Mandarin restarts, interrupted phrases and corrections. No benchmark transcripts."""
from random import Random
from hashlib import sha256
from pathlib import Path
import json
import re
from codec import BLANK, DELETE
from focus import clean
from selfrepair import drop
from clause6 import aligned, HES, ENDINGS, INTRO, OTHER
from restarts import clauses, OPEN, FOLLOW
from samples import encode,mix
from judge import letters
from cadence import measure,bucket

SEED=818247
HESITATE=['嗯','呃','额','啊','嗯那个','呃那个','嗯就是','啊就是','呃我','嗯我','额就是','怎么说呢','呃就是','嗯其实']
STOP=['，','','','。','，','，']
CHOICES=[
 ('改成 设为 换成 调到 选 用','深蓝色 白色 橘色 橙色 紫色 黑色 粉红色 靛蓝色 亮黄色 浅绿色'),
 ('到 去 先去 在 经过 路过 跑到','天桥 火车站 机场 中心广场 体育馆 新校区 咖啡馆 写字楼 地铁站'),
 ('搬到 放在 移到 挪到 留在 安排在','大厅 门后 会议室 展厅 旁边 茶水间 地下室 正门 侧门 仓库'),
 ('买 要 选 点一份 准备 换成 改成 加','豆浆 苹果 芝士蛋糕 拿铁 橙汁 柠檬水 半糖奶茶 矿泉水 玉米粥 热牛奶'),
 ('坐 改坐 换成 要坐 乘坐 先坐','高铁 动车 火车 飞机 公交车 出租车 轮船 地铁'),
 ('选 换成 调成 改成 设成 用','宋体 楷体 隶书 黑体 圆体 仿宋 斜体'),
 ('借 拿 带 买 取 换成 换 带上 找','录音笔 螺丝刀 望远镜 数据线 打印机 说明书 画册 手套 钥匙 平板电脑 身份证 耳机'),
 ('定在 改到 订在 挪到 安排在 约在','周一 周四 周五 周六 周日 明早 后天下午 周二晚上 周三上午 下周五'),
 ('改成 设为 调成 换成 调到','百分之五十 百分之十 百分之二十 百分之八十 65% 32% 99% 60% 85%'),
 ('改为 设成 设为 设置为 改成 调为 换成','四十秒 十五秒 六秒 七十秒 20秒 39秒 15秒 32秒 83秒 300毫秒 120毫秒'),
 ('定在 改到 安排在 约在 挪到','八点 档期内 九点半 十点 上午八点 下午两点 星期日上午'),
 ('选择 请 改找 找 先问 问一下','小叶 小杨 王总 老李 张老师 周工 李师傅 隔壁同事')
]
CUES=['说错了','不对','不对','我说错了','口误','改口','哦不','啊不','不不不','噢不','应该是','我是说','不对不对','更正一下','我想说的是','呃不对','不是这个','抱歉我说错了']
LEADS=['','先','我们','请','我希望你','我准备','那就','明天我打算','你先','他们打算','这样吧，','麻烦你','等一下帮我','还得','关于刚才的事，','我得','我说他可以','最好还是','其实我想']
TAILS=['。','吧。','，麻烦了。','，其他的保持不变。','，要不再看看？','，我一会儿过来。','，就这样。','就可以了。','就行。','，你觉得怎么样？']


def exchange(r):
    p=r.choice
    verbs,options=p(CHOICES)
    a,b,c=r.sample(options.split(),3)
    verb=p(verbs.split())
    lead=p(LEADS)
    v=p([verb,verb,verb,'','改成','换成'])
    cue=p(CUES)
    # Reject a value, report someone else's preference, or pose a choice.
    if r.random()<.26:
        return clean(lead+verb+a+p(['不对，'+v+b+'也不对。','，还是'+v+b+'好？',
          '，不是'+v+b+'。','。她想'+v+b+'。','，你看对不对？','不对，那就别'+v+b+'。',
          '，另外那份'+verb+b+'。','，后来又'+verb+b+'。','不对吗？'+verb+b+'不合适吧？',
          '，请不要'+verb+b+'。','，如果不行再'+verb+b+'。','，不是说好了要'+verb+b+'吗？']))
    if v and v!=verb and v not in verbs.split():
        v=verb
    discarded=a+p(STOP)+cue+p(STOP)
    if r.random()<.30:
        discarded+=v+b+p(STOP)+p(CUES)+p(STOP)
    if v and v!=verb:
        return clean(lead)+drop(verb+discarded)+clean(v+c+p(TAILS))
    return clean(lead+verb)+drop(discarded+v)+clean(c+p(TAILS))


def speech(r,pool,dev):
    p=r.choice
    line=p(pool)
    if r.random()<.55:
        line=p((OTHER if dev else INTRO)+OPEN)+p(ENDINGS+FOLLOW)
    start=0 if r.random()<.43 else r.randrange(len(line)-4)
    n=r.randint(1,min(len(line)-start-2,12))
    left,head,rest=line[:start],line[start:start+n],line[start+n:]
    gap=p(STOP)
    style=r.randrange(10)
    if style==0:
        lead=head[0]*r.randint(1,2)+gap
    elif style==1:
        lead=head+p(HESITATE)+gap
    elif style==2:
        lead=head+gap+head[:r.randint(1,n)]+p(HES)
    elif style==3:
        lead=head+gap+p(HESITATE)+p(STOP)+head[:r.randint(1,n)]+p(STOP)
    elif style==4:
        lead=head[:r.randint(1,n)]+gap+p(['就是','那个','就','我觉得','然后','嗯','呃'])+p(STOP)
    elif style==5 and len(left)>2:
        k=r.randint(1,min(len(left),6))
        lead=left[-k:]+head+p(['','的','这','在','要','想'])+gap
        head=left[-k:]+head
        left=left[:-k]
    elif style==6:
        lead=head+p(['个','来','去','就要','的','嗯','在','有','是','那个','怎么','给'])+p(STOP)
    elif style==7:
        lead=p(['嗯，','呃，','额','呃，那个，','嗯那个，','嗯就是，','呃就是，'])
    elif style==8:
        lead=head+gap
    else:
        lead=head[:r.randint(1,n)]+p(STOP)+head+p(HES)
    return clean(left)+drop(lead)+clean(head+rest+p(['。','。','，你说呢？','，等有空再聊。','']))


def preserve(r,pool):
    p=r.choice
    a,b=r.sample(pool,2)
    pronoun=p(['他说','我想','她觉得','他自己','那个人','我记得','请你','你们觉得'])
    cue=p(['嗯','哦','就是','我觉得','他们','已经','对','不是','还有','我也','那个','这些'])
    theme=p(['快去','等一等','不要','好好','太好了','非常','很重要','千万','真的','看看','说说','小心点','慢一点','别动'])
    return clean(p([cue+'，'+a+'。',pronoun+a+'，'+pronoun+b+'。',theme+'，'+theme+'，'+a+'。',
        a+'的意思就是'+b+'。',a+'，那'+a+'的原因是什么？','不要'+a+'，不要'+a+'的时候忘了'+b+'。',
        '听我讲，'+theme+'，'+theme+'。',pronoun+'去见他，'+pronoun+'去见他的同学。',
        '我刚刚说的是'+cue+'，'+cue+'就是我的回答。','要不要'+a+'？要不要'+a+'得看'+b+'。',
        '如果'+a+'，就'+b+'。','我想先听听'+a+'的想法。','可能是'+a+'，也可能是'+b+'。',
        '刚才不是说'+a+'吗？'+a+'这件事可能得再等等。']))


def generate(work,part,seed,count,speech_stage):
    dev=part=='dev'
    pool=clauses(work/'mt5'/(part+'.tsv'))
    r=Random(seed)
    if speech_stage:
        for row in aligned(work,part):
            yield row
            if not dev:
                for _ in range(9):
                    yield clean(r.choice(LEADS)+r.choice(OPEN)+'，')+row
    for _ in range(count):
        x=r.random()
        row=(speech(r,pool,dev) if x<.42 else exchange(r) if x<.76 else preserve(r,pool) if x<.94 else clean(r.choice(pool)))
        if r.random()<.30:
            other=clean(r.choice(pool)+'。')
            row=other+row if r.random()<.55 else row+other
        if r.random()<.16:
            for t in row:
                t[1]=''
        yield row
    yield from mix(work,part,count//2,False)


def dataset(work,parent,speech_stage):
    chars=json.loads((parent/'model/generator.json').read_text('utf8'))['tokens']
    vocab=json.loads((parent/'model/vocab.json').read_text('utf8'))['vocab']
    seen=set()
    result=[]
    hashes={}
    for part,n in [('dev',1900),('train',12000 if speech_stage else 25800)]:
        seed=SEED+int(part=='dev')+100*speech_stage
        rng=Random(seed)
        rows=[]
        keys=set()
        for row in generate(work,part,seed,n,speech_stage):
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
