"""Stage two. Derive short, aligned lexical edits from training speech only."""
from collections import Counter,defaultdict
from difflib import SequenceMatcher
from random import Random
import re

from codec import BLANK,DELETE,split
from focus import clean
from recordings import pairs
from refit import sha
from restarts import clauses, generate as rehearsal, DOUBLE, LINK, PRONOUN, FOLLOW, LEAD
from selfrepair import drop
from train import distinct_rows

SEED=709251
STOP=re.compile(r"[他她它你您我谁哪不未无没否别是与而和或且必从至但更须需该能应以可再于给让使将把并被得的地了才只就有做全已对会为从再在即要第几零〇幺两一二三四五六七八九十百千万亿年月日分时秒点元国省城市县路村]")
HAN=re.compile("[一-鿿]+")
# Context-bearing whole words. The sound class is never sufficient for a substitution.
LEX="""
气温 汽温 气闻
地球 地求
气候 汽候
气压 汽压
温度 温渡
湿度 失度
天气 天汽
降雨量 降雨亮
空气 空汽
温室气体 温室汽体
距离 距里
高度 高渡
森林 申林
环境 环镜
植物 植勿
生物 生务
动物 动务
历史 历使
科学 科穴
实验 实燕
研究 研就
技术 技数
材料 材聊
结构 结够
设备 设被
数据 数剧
系统 系桶
显示 显式
运行 运型
分析 分晰
照片 照骗
视频 视屏
屏幕 平幕
消息 消习
交流 交留
报告 报高
保险 保显
工作 工做
工作日 工做日
公司 公思
公共 公供
资料 资聊
会议 会意
交通 交痛
运输 运书
学校 学效
医院 医愿
旅行 旅型
费用 费佣
价格 价各
质量 制量
数量 数亮
内容 内荣
时间 时见
建筑 建住
景色 景涩
问题 问提
原因 原音
事情 事请
方式 方试
结果 结裹
发现 发献
影响 影像
能力 能利
中心 忠心
经济 经记
制作 制做
特别 特憋
社会 社惠
服务 服物
完成 完城
发生 发声
速度 速渡
继续 继序
联系 联糸
了解 了结
介绍 介召
运动 运冻
训练 训炼
证明 正明
当地 当底
部分 部份
原来 原莱
健康 建康
发展 发涨
地区 地曲
现在 现再
测试 测式
情况 请况
位置 位子
主要 主药
语言 语严
提供 提工
新闻 新文
记录 记路
城市 城是
计划 计化
变化 变话
""".strip()
# Only unambiguous multi-character terms are kept without mined support.
AMBIGUOUS=set("显式 照骗 会意 原音 影像 忠心 发声 了结 位子 新文 部份 时间 事请 价各 问提 运书 现再 当底 申林 运型 能利".split())


def learned_slots(train,corpus):
    """Collect grounded one/two-character confusions. No proper-name guessing."""
    refset=Counter()
    pairs_seen=Counter()
    for line in corpus:
        for n in (2,3):
            refset.update(line[i:i+n] for i in range(len(line)-n+1))
    # Sound-like pairs may be real words in isolation. Limit them to a repeated,
    # error-free neighbour in the training transcripts.
    for raw,correct in train:
        a=split(raw)[0]
        b=split(correct)[0]
        for tag,i,j,k,l in SequenceMatcher(None,a,b,autojunk=False).get_opcodes():
            if tag!="replace" or not 1<=j-i<=2 or j-i!=l-k:
                continue
            x,y="".join(a[i:j]),"".join(b[k:l])
            if not HAN.fullmatch(x+y) or STOP.search(x+y):
                continue
            for left,right in [(1,0),(0,1),(1,1)]:
                if min(i,k)<left or min(len(a)-j,len(b)-l)<right or j-i+left+right>3:
                    continue
                if a[i-left:i]!=b[k-left:k] or a[j:j+right]!=b[l:l+right]:
                    continue
                bad,good="".join(a[i-left:j+right]),"".join(b[k-left:l+right])
                if HAN.fullmatch(bad+good) and refset[good]>=2 and refset[bad]==0:
                    pairs_seen[(bad,good)]+=1
    # A sound-alike with several plausible targets is not a safe slot.
    possibilities=Counter(bad for bad,good in pairs_seen)
    return [(bad,good) for bad,good in sorted(pairs_seen) if possibilities[bad]==1]


def dictionary(train,source,spec):
    slots=learned_slots(train,source)
    taken={w for alt in spec["confusions"].values() for w in alt}
    accepted={}
    for line in LEX.splitlines():
        good,*rest=line.split()
        for bad in set(rest):
            if (bad!=good and len(bad)==len(good) and bad not in taken|AMBIGUOUS):
                accepted[bad]=good
    # Mined contrasts train the encoder with the surrounding words. They
    # never become global replacements or a dictionary of named entities.
    by_target=defaultdict(list)
    for bad,good in sorted(accepted.items()):
        by_target[good].append(bad)
    return dict(by_target),slots


def recognized(train,slots):
    # Require support from the same alignment and an independent occurrence.
    # Keep all other words as context. No deleted name or number is invented.
    for x,y in train:
        row=clean(x)
        a=[w[0] for w in row]
        b=split(y)[0]
        edits=SequenceMatcher(None,a,b,autojunk=False).get_opcodes()
        for cmd,i,j,k,l in edits:
            if cmd=="replace" and j-i==l-k and 0<j-i<=2:
                supported=any(i>=lt and k>=lt and
                              ("".join(a[i-lt:j+rt]),"".join(b[k-lt:l+rt])) in slots
                              for lt,rt in ((1,0),(0,1),(1,1)))
                if supported:
                    for s,t in zip(range(i,j),range(k,l)):
                        if a[s]!=b[t] and HAN.fullmatch(a[s]+b[t]) and not STOP.search(a[s]+b[t]):
                            row[s][2]=b[t]
            if cmd=="delete" and 0<j-i<=12 and (a[j:2*j-i]==a[i:j] or
                    (i>=j-i and a[2*i-j:i]==a[i:j])) and HAN.fullmatch("".join(a[i:j])):
                for pos in range(i,j):
                    row[pos][2:]=[DELETE,""]
        if 2<=len(row)<=144:
            yield row
        if 2<=len(b)<=144:
            yield clean(y)


def augmented(paths,train,lex,slots,seed,count,dev):
    r=Random(seed)
    p=r.choice
    source=clauses(paths)
    choices=sorted(lex)
    frames=[("我们观察到","发生了变化"),("目前","还没有太大变化"),("研究了","和周围环境的关系"),
            ("按照","计算结果"),("关于","有什么值得注意的吗"),("考虑到","的实际情况"),
            ("现在的","还算正常"),("这次的","与以往不同"),("大家对","有了新的了解"),
            ("检查一下","是否符合要求"),("谈到了","和未来发展"),("报告里提到了","的问题")]
    located=defaultdict(list)
    for x in source:
        for good in choices:
            if good in x:
                located[good].append(x.split(good,1))
    stems=[s for s in LINK+PRONOUN if len(s)==2 and len(set(s))>1]
    real=[s for s,_ in train if 6<len(s)<57]
    yield from recognized(train,slots)
    for _ in range(count):
        end=p(["。","。","。","。","，还有其他原因。","，后续还需要核实。"])
        q=r.random()
        if q<.30:
            good=p(choices)
            bad=p(lex[good])
            left,right=p(located[good]) if located[good] and r.random()<.72 else p(frames)
            if dev:
                left=p(["另外，","他想解释一下","会上谈到了","简要分析了","因为"])+left
            prefix=p(LEAD)
            if r.random()<.58:
                row=clean(prefix+left)+[[c,"",d if c!=d else BLANK,""] for c,d in zip(bad,good)]+clean(right+end)
            else:
                row=clean(prefix+left+good+right+end)
        elif q<.62:
            before=p([p(LEAD),p(source)[:r.randint(2,6)],p(real)[:r.randint(2,6)]])
            start=p(stems)
            tail=p([p(FOLLOW),p(source),p(real)[:16]])
            bridge=p(["","","","，","，嗯，","呃","。","，就是，"])
            if r.random()<.22:
                start=tail[:r.randint(3,9)]
                row=clean(before)+drop(start+bridge)+clean(tail+end)
            else:
                row=clean(before)+drop(start+bridge)+clean(start+tail+end)
        elif q<.74:
            s=p(real)
            cut=r.randint(2,min(18,len(s)-2))
            row=drop(s[:cut]+p(["","，","，呃，"]))+clean(s)
        elif q<.88:
            # Include actual clipped or noisy input on either side of a hesitation.
            token=p(stems)
            place=p(["里面","手头","这里","路上","他","当时","旁边","屏幕上","家里","接着","这会儿","对方"])
            intro=p(["嗯，","呃，","","",""])
            row=drop(intro)+clean(place)+drop(token)+clean(token+p(FOLLOW)+end)
        elif q<.93:
            row=drop(p(["嗯，","呃，"]))+clean(p(["请你","麻烦","能不能","请帮我","可以的话","能帮忙"])+p(FOLLOW)+end)
        else:
            row=clean(p(LEAD)+p(DOUBLE)+p(source)+end)
        for item in row:
            if r.random()<.15:
                item[1]=""
        if 3<len(row)<=144:
            yield row
    yield from rehearsal(paths,seed+404,count//2,dev)


def examples(work,spec,seen):
    base=work/"mt5"
    train=pairs(work,"train")
    dev=pairs(work,"dev")
    source=clauses(base/"train.tsv")
    lex,slots=dictionary(train,source,spec)
    extra=sorted({a for term,errors in lex.items() for bad in errors
                  for a,b in zip(term,bad) if a!=b}.union(
                  a for bad,term in slots for a,b in zip(term,bad) if a!=b)-set(spec["actions"]))
    spec["actions"].extend(extra)
    spec["spokenLexicon"]=lex
    validation=list(distinct_rows(augmented(base/"dev.tsv",dev,lex,set(slots),SEED+1,1550,True),seen))
    rows=list(distinct_rows(augmented(base/"train.tsv",train,lex,set(slots),SEED,24600,False),seen))
    meta={"trainingAudio":len(train),"developmentAudio":len(dev),"newActions":len(extra),
          "minedPairs":len(slots),"lexicalForms":sum(map(len,lex.values())),"seed":SEED,
          "asr":{part:sha(work/("pcm-"+part)/"asr.json") for part in ("train","dev")}}
    return validation,rows,meta
