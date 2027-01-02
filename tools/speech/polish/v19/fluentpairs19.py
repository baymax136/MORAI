"""Supervise an optional speech-flow preview from train-only backgrounds.

Two disjoint sets of meeting dates and noun inventories, deterministic
augmentation, and a held-out isolation audit. Half the examples explicitly
teach retention. In particular, the hesitation 嗯 may itself be the answer.
The positive examples never normalize names, polarity, numbers or facts.
Each insertion has a tested inverse by construction.
"""
from pathlib import Path
from collections import Counter
import random,re,sys
from field19 import digest,data,h,save,fingerprint
from turnpairs19 import corpus
from turnspan19 import annotate,render,KEEP,OUT,NEW,CUE,SAME

SEED=1903557
SUBJECT='我 你 他 她 我们 他们 她们 咱们 你们 您 自己 家里 大家 这 这边 那 那边 那个 然后 这个 这些 那些 这种 这样的 这个时候 我觉得 我感觉 就觉得 这个事情 他现在 所以 就是 现在 其实 并且 基本上 所以说 比如说 比如 对于 主要是 只是 关于 可是 因为 还有 然后呢 我想 需要 如果 咱们说 我们说的 像 也是 就 也 在 有 都 再 已经 就是说 就是这个 它 我这边 目前 后面 总之'.split()
HEAD='至少 主要是 然后 我说 我觉得 其实 觉得 那我 还有 这个 这边 那个 目前 咱们学校 每一个 大家的 你的 家里面 店里 那他们 您看 对 好 行 嗯 哦 对了 第一 我们这儿 刚才那位 也就是说 说实话 情况是 以前 尤其是 一般来讲 关于'.split()
MID='就是 大家 也能 基本上 希望 要求 都要 已经 建议 我们 他们 应该是 可能 还有 说的是 也有 遇到 如果 是在 包括 是 有 可以 要 得 需要 还是 也 也不是 不是那种 打算 决定 继续 现在 今天 以后 经常 其实 非常 我看 我想 愿意 都可以 感觉 有点 应该 就是说 可以说是 主要有'.split()
VERB='问一下 买一点 准备一点 拿上 看一看 改进 解决 联系 处理 认真考虑 怎么选择 建议 组织 关注 了解 关心 调查一下 先清点一下 看到 查看 挑选 统一安排 想到 听到 参考 通过 提高 注意 提供 介绍 统计 介绍一下 讲一讲 留一个'.split()
END='是这样吧 是吧 对吧 对不对 你说呢 这个就可以了 他刚才问我了 不然人家怎么做呢 就这个意思 可以的 你怎么看 后面再统一安排 我之前提过的 还有一点 别的就没有了 感觉还可以 先听听大家的意见 我说完了 我们再讨论一下 你觉得怎么样 行吗 没听清楚 你们说呢 说说你的看法 还有其余的问题吗'.split()
STRONG='非常 很多 特别 真的 太好 好好 好 极其 太 绝对 很 非常好 好多 超级 真 太多 很好 多次 无数次 反复 说了 不行 不对 千万 一定 不要 不能 是的 谢谢 好的 对 没有 绝不 不是 必须 不 停 走 快 慢 别 别动 走开 注意 危险 请让开 冷静 安静 别急 不知道 不用 可以 记住 喂 喂喂 哈 哈哈 拜托 回来 救命'.split()
DUP='爸爸 妈妈 奶奶 姐姐 弟弟 妹妹 爷爷 哥哥 天天 好好 儿童 年年 试试 看看 说说 找找 想想 问问 练练 谢谢 刚刚 仅仅 叔叔 婆婆 娃娃 宝宝 星星 往往 洋洋 纷纷 经常 人人 天天 大大小小 明明 乐乐 青青 娟娟 欢欢 森森 安安 甜甜 洋洋 毛毛 慢慢 静静 点点滴滴 冉冉 笑笑 花花 等等 牛牛 西西 来来往往 吃吃喝喝 一一 一点一点 家家户户 慌慌张张'.split()
FILL=('呃','呃','呃','嗯','嗯','呃呃','嗯嗯','呃嗯','嗯呃')
SOURCE='请朗读 请你照读 这句是原话 听我练习 他说的是 朋友说 我的话是 字幕上写着 要逐字记下来 演员这样说 按照原话写 把重复带上 这句话里有口误 故意重复 请原样保存 下面的口述请一字不动 你看这个词 引号里就是 我想用重复表示强调 我只是复述 我没有说错 他们的台词是 对话里说的是'.split()
ANSWER='我听到他回答 对面只说了一个 那我说好你就说 有人说 你应一声 他回了一声 她轻声说 我跟他打招呼他回我 他回答 我问她要不要她说 你满意吗他回答 她跟我说 你觉得怎么样呢他说'.split()
QUEST='你能听到吗 行不行 可以吗 你同意吗 要不要再买 好了吗 定了吗 对吗 答应了吗 收到没有 有人吗 是你吗 我说得对吗 有时间吗 吃过吗 愿意吗 能做到吗 看到了吗 听清了吗'.split()
GUARD=re.compile('原话|逐字|演示|说错|口误|录音|改成|还是说|不不|读成|我们我们|说的是那个字|好的好的|对对|我我|你你|她她|他他|就是就是|这个这个|那个那个|然后然后|呃|嗯')
WORD=re.compile('|'.join(map(re.escape,sorted(SUBJECT,key=len,reverse=True))))
PUNCT='，。？！、：；'


def make(side,pool,lines):
    rng=random.Random(SEED+int(side=='valid'))
    one=rng.choice
    bases=[s for s in lines if not GUARD.search(s)and len(s)<=81 and '：' not in s]
    assert len(bases)>55
    def bridge():
        t=one(HEAD)+one(('，','','，',''))+one(MID)+one(VERB)+one(pool.nouns)
        return t+one(('，','。','，','，'))+one(END)+'。'
    def plain():
        return one(bases)if rng.random()<.64 else bridge()
    def neg(n):
        t=plain()
        if n=='response':
            ans=one(['嗯','嗯嗯','嗯','嗯','嗯','呃'])
            return one(QUEST)+'？'+ans+one(('。','。','！','，','……','？','，'))+t
        if n=='quote':
            term=one(SUBJECT)
            return one(SOURCE)+one(('，','：','。',''))+one((term+term,term+'，'+term,one(FILL)+'，','嗯','呃，嗯，'))+t
        if n=='answer':
            return one(ANSWER)+one(('','，','：'))+one(FILL)+one(('。','，','了一声，','了一下，','，他就走了。','。'))+t
        if n=='answer-start':
            return one(('嗯','嗯','嗯嗯','嗯','嗯哼'))+one(('，','','。','，','，'))+one(('知道','好','行','对','对呀','我明白','是的','可以','同意','是啊','有','收到了','就这么定了','没问题','不是','好的','听到了','我知道了','谢谢','成','可以的','你说','那行吧','收到'))+one(('。','，','。'))+t
        if n=='intensify':
            x=one(STRONG)
            return one(HEAD)+one(('，',''))+x+one(('，','、','','','，',''))+x+one(('，','。','',''))+one(VERB)+one(pool.nouns)+'。'
        if n=='name':
            return one(HEAD)+one(('叫','要找','刚好有个','，','都在找','是','去喊','特别喜欢','认识那个'))+one(DUP)+one(VERB)+one(pool.nouns)+'。'
        if n=='role':
            p,q=rng.sample(('你','他','我','她','您','我们','他们','大家','你们','咱们'),2)
            v=one(('找','看','看着','盯着','等','问','给','告诉','帮','想着','跟着','追','拉着','送','接','叫','问了','认识','信任','知道','让','支持','去接','管','对付','惦记','需要','通知','联系','反对','照顾','轮到','担心','说','催','叫上'))
            return one(HEAD)+one(('，','','。'))+p+v+q+one(('，','','。','，','、',' 呃，'))+q+v+p+'，'+one(END)+'。'
        if n=='count':
            s=one(('一个','一年','两次','一个个','一次','十','二十','一份','每个','一点','两包','一人','一台','一天','一月','一次次','一组','一条','一格','一笔','一段','一层','一首','一批','一排','双份','这件'))
            return one(HEAD)+one(MID)+s+one(('','，','、',''))+s+one(('地','的',''))+one(VERB)+one(pool.nouns)+'。'
        if n=='leave':
            start=one(('嗯，','嗯嗯，','嗯，','嗯。','嗯嗯。','嗯哼，'))
            return start+t
        if n=='speech':
            return t
        if n=='adjacent':
            return one(('每一件','一个','每个','每个人','只有一个','那边有一个','有的人','每周','今天的这个','每段','拿下这个','管好那个','先办这个'))+one(('，','。','，呃，',''))+one(('这个','那边','每周','这一个','那一个','那个','另一个','今天','一共','还有一个','能用的那个'))+one(VERB)+one(pool.nouns)+'。'
        raise KeyError(n)

    def sample():
        if rng.random()<.46:
            n=one(('response','quote','quote','answer','answer-start','leave','leave','name','intensify','intensify','role','role','role','adjacent','count','count','speech','speech'))
            t=neg(n)
            return n,0,t,[0]*len(t)
        t=plain()
        points=list(WORD.finditer(t))
        if not points:return
        m=one(points)
        p=m.start()
        if p and t[p-1]==t[p]:return
        target=m[0]
        side=one(('repeat','repeat','prefix','fragment','connector','hesitate','hesitate','stuck','initial','initial','double'))
        if side in ('initial','hesitate'):
            if side=='initial':
                p=0
                target=t[:1]
            else:
                if p<3 or t[p-1]in '。？！；：':return
                if t[p-1]=='，' and p<=4:return
            filler=one(('呃','呃','呃','呃呃')) if side=='initial' else one(FILL)
            pause=one(('，','','，','')) if p==0 or t[p-1]=='，'else ''
            parts=[(KEEP,t[:p]),(OUT,filler),(CUE,pause),(NEW,target),(KEEP,t[p+len(target):])]
            cls=2
        else:
            if side=='prefix':
                if len(target)<2:return
                cut=target[:1]
            elif side in ('fragment','connector'):
                cut=re.match('[一-鿿]{1,7}',t[p:])[0][:rng.randint(2,5)]
                if len(cut)<2:return
                target=cut
            else:
                cut=target
            if re.search('[一二三四五六七八九零几不没每很都太无未]',cut):return
            pause=one(('', '', '，', '，', '', '，呃，','，嗯，')) if side!='prefix' else ''
            if side in ('stuck','double'):
                cut=cut*rng.randint(2,3)
            if p>=len(cut) and cut==t[p-len(cut):p]:return
            parts=[(KEEP,t[:p]),(OUT,cut),(CUE,pause),(NEW,target),(KEEP,t[p+len(target):])]
            cls=3 if pause else 1
            if side=='double':
                cls=4
                later=[z for z in points if z.start()>p+len(target)+2]
                if not later:return
                m2=one(later)
                parts=parts[:-1]+[(KEEP,t[p+len(target):m2.start()]),(OUT,m2[0]),(NEW,m2[0]),(KEEP,t[m2.end():])]
        text,tags=annotate(parts)
        assert render(text,tags)==t
        return side,cls,text,tags
    return sample


def build(w,parent,out,train,valid):
    avoid={h(a['expected'])for key in ('speech19','aishelltrain')for a in data(w,key)}
    examples={}
    registry={}
    proof0={}
    seen=set()
    earlier=set()
    counts={}
    for side,proof,base,lines,meta in corpus(w,parent):
        proof0[side]=meta
        items=examples[side]=[]
        count=counts[side]=Counter()
        sample=make(side,base,lines)
        used=set()
        size=valid if side=='valid' else train
        for _ in range(size*12):
            if len(items)==size:break
            pack=sample()
            if not pack:continue
            group,mode,text,tags=pack
            if not 7<=len(text)<=94 or re.search('[\r\n\t]',text):continue
            y=render(text,tags)if mode else text
            a,b=h(text),h(y)
            if mode and a==b or a in seen or {a,b}&avoid or {a,b}&earlier:continue
            if mode and not any(v==NEW for v in tags):continue
            used.update((a,b))
            seen.add(a)
            items.append([text,mode,tags])
            count[group]+=1
        print(side,len(items),dict(count),flush=True)
        assert len(items)==size
        earlier.update(used)
        registry[side]=sorted(used)
    out.mkdir(exist_ok=False)
    save(out/'examples.json',examples)
    save(out/'registry.json',registry)
    save(out/'manifest.json',dict(seed=SEED,sha=digest(out/'examples.json'),registry=digest(out/'registry.json'),
        source=proof,groups=proof0,sizes={k:len(v)for k,v in examples.items()},counts=counts,
        sourceCode={k:digest(Path(__file__).with_name(k+'.py')) for k in ('fluentpairs19','turnpairs19','turnspan19','dataset19')}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Require assertions')
    w,parent,folder=sys.argv[1:]
    build(Path(w),Path(parent),Path(w)/folder,138000,8400)

