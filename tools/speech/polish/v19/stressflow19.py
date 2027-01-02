"""Self-contained non-recorded contrast tests for the optional preview.

Run separately from final reference scoring. Every control is intended to be
unchanged, including capitalization and punctuation. Examples with protected
text and a review flag use identical drafts to the positive control.
"""
from pathlib import Path
import argparse,itertools,random
from collections import Counter
from field19 import digest,fingerprint,save

PRONOUN=['你','我','他','她','他们','我们','你们','大家']
PREDICATE='等 问 盯着 看着 送 给 跟着 牵着 催促 联系 找 替 帮着 帮助 照顾 跟 拉着 想念 记住 看 教 轮到 还给 陪同 陪 保护 赞成 在乎 喜欢 惦记 反对'.split()
PHRASE='你你看着风筝别跑。 我我觉得这个主意不错。 这这边已经安排好了。 我们我们明天要去散步。 呃，我们明天下午再讨论一下。 呃我想买一盆文竹。 然后，然后我拿着这本书回家。 老爷子觉得我我确实应该再考虑一下。 所以，所以他就带着工具过去了。 这个这个地方现在已经修好了。'.split()
CONTEXT={
'quoted':'请一字不差地照着念 对白写的是 他对我说 “ 这是我听到的原话 把以下内容照实记下 他说的是 信上写着 下面是表演台词 刚才听到这样一句 演员模仿他说 下面是课文 节目里的原句是 请把下一句话原样留下 别替我改 这些是证词'.split(),
'history':'这个人说话会重复这里要保留 复述的时候注意一个字也不能少 口音也要记录 像平时那样拖长音 之前我嘱咐过要照抄 音节有点卡顿别改 说快了也不要动 保持原样就好 不用帮忙改写 这些话需要逐字核对 我选择故意强调 请保留原原本本的样子 不要帮我删掉重说的字 我学的是这一段说话 别把重叠的字省去 不要改动'.split(),
'permission':'另一位在说话 等我核实了再决定 你听到有人说 这不是我最终的决定 两个人都说了 这两个人说法一样 现在仍然没定 如果明天还下雪 假如你还是想试试 这句话还要回去再商量 有人不同意 对面小孩又念了一次 之前的要保留 我想学他的说话方式 改变主意的过程你也得写出来'.split()
}
CRITICAL='给小夏转账三百元 把它发到工作群 催他签署合同 把票据寄到这个地址 把锁打开 晚上记得吃药 写上电表编号 我再念一遍门禁密码 别忘了收款 现在就发给小张 今天不要退款 别下单 明天要去医院做手术 不要发邮件 取消这次付款 代签这份协议'.split()
REPEAT='好好 看看 谢谢 大大 小小 天天 年年 明明 想想 说说 听听 试试 问问 弟弟 妹妹 爸爸 姐姐 叔叔 一本一本 一张一张 一个一个 三个三个 一点一点 两斤两斤 两个两个 一人一人 家家户户 排排 一一 标标准准 人人 久久 快快 慢慢 一次一次 各个 个个 一天一天 常常 不不 不行不行 绝对绝对 非常非常 确实确实 特别特别 不必不必 换换 停停 认真认真 必须必须 谢谢谢谢 记住记住 真真 记清记清 不要不要 一个个 一组一组 一颗一颗'.split()
NAME='佑佑 嘉嘉 仁仁 淘淘 果果 妙妙 红红 乐乐 慧慧 心心 友友 依依 田田 好好 孟孟 维维 茂茂 久久 清清 团团 花花 安安 东东 阳阳 天天 欣欣 敏敏 言言 谢谢 珍珍'.split()
YES='你还在吗 还好吧 行不行 你收到没 能不能听到我说话 有没有时间 这条是给你留的吧 我们一起出发好吗 您能再说一次吗 你是不是也这样想的 现在你要出门吗 小李看到了没 差不多了吧 这么定可以不'.split()


def authored():
    rng=random.Random(19003851)
    def rows():
        for v in PREDICATE:
            for x in PRONOUN:
                y=rng.choice([p for p in PRONOUN if p!=x])
                for pause in ('','，','。'):
                    yield 'roles',y+v+x+pause+x+v+y+'，两边都要算。'
        for src in PHRASE:
            for label,lines in CONTEXT.items():
                for part in lines:
                    yield label,part+('，'if part!='“'else '')+src+('”'if part=='“'else'')
            for part in CRITICAL:
                yield 'critical',src+part+'。'
        for s in REPEAT:
            for pre in ('大家要','周末再一起','他说他会'):
                yield 'repeat',pre+s+'准备一下。'
        for s in NAME:
            for t in ('我请{}周五过来一起吃饭。','大家刚刚见过{}了。','{}今天不会来上课。','楼下那位叫{}。'):
                yield 'names',t.format(s)
        for head in YES:
            for response in ('嗯','嗯嗯','呃','呃呃'):
                for pause in ('。','？','，',''):
                    yield 'reply',head+pause+response+'，我明天再来。'
        for s in ('我','我觉得','他','你看','你','这些','他们','大家','我们','您','这个'):
            for t in ('请照录{}。','我用连续两个{}来加强语气。','不要把{}去掉。','你能读{}这个词吗？','他说的是{}这几个字。'):
                yield 'mention',t.format(s+s)
        for s in ('我去接你你就别回头了。','说到教育，教育就该有耐心。','给我，我来拿着。','先帮我，我再帮你。','老师夸我们我们要感谢他。',
                  '我想见他他也想见我。','小刘去找她，她也许很忙。','给我们，我们会帮你核实。','他刚才刚才到家吗？',
                  '不能迁就就业困难就不管了。','当然，然后我们还有一个问题。','他自己就就业这件事做了说明。','是啊，我知道我我也遇到过这种事。',
                  '我不要这个，这个太小了。','先别拿那个那个还没修好。','我们还有这些这些是你们的。',
                  '我们要说的是所以所以然有区别。','各个大都会聚集了很多人。','那那边的情况怎么样？','他最后嗯了一声，又继续看着我。'):
            yield 'boundary',s
    unique=set()
    for g,t in rows():
        if t in unique:raise ValueError('Repeated control')
        unique.add(t)
        yield g,t


def run(args):
    from bench19 import start,runtime
    e,a=start(args.root)
    import fluent19
    tests=list(authored())
    outputs=[]
    bad=[]
    scores={}
    for i,(g,t)in enumerate(tests):
        y,m=fluent19.readable(e,t)
        assert not any(v for k,v in m.items() if 'fallback'in k.lower())
        outputs.append(y)
        scores.setdefault(g,Counter()).update(n=1,identical=int(y==t))
        if t!=y:bad.append([g,t,y,m])
        if i%300==299:print(i+1,len(bad),flush=True)
    positive=[]
    for t in PHRASE:
        y,m=fluent19.readable(e,t)
        if y!=t:
            assert fluent19.readable(e,t,terms=[t])[0]==t
            assert fluent19.readable(e,t,context='请逐字保留原话。')[0]==t
            for key in ('overlap','manual','important','incompleteCheck','presence','hiddenSpeech','gapReview','clockReview'):
                assert fluent19.readable(e,t,audit={key:1})[0]==t
            positive.append((t,y))
    save(args.output,dict(model=e.config['checkpoint'],source=digest(Path(__file__)),cases=fingerprint(tests),
                          predictions=fingerprint(outputs),runtime=runtime(args.root),scores=scores,issues=bad,
                          optional=dict(available=len(PHRASE),edited=positive)))
    print(len(tests),len(bad),len(positive),scores,flush=True)
    if args.require:assert not bad and len(positive)>=6


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())

