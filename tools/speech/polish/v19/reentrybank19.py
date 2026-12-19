"""Reentry training using disjoint training days and reversible operations.
The positive examples have an exact retained onset. Controls include real
word reduplication, boundaries between two roles and speakers, and sounds.
No test ASR text or control-model supervision is used.
"""
from pathlib import Path
from collections import Counter
import re,random,sys
from field19 import data,h,load,save,digest
from turnspan19 import KEEP,OUT,CUE,NEW,render,annotate
from turnpairs19 import corpus
from smoothbank19 import original,generate,INTRO,ACTION,ADV,PEOPLE,VERB,RELATION,BRIDGE
SEED=791639
ADVERB='尤其是 因为 另外 继续 刚刚 以往 主要是 仍然 基本上 首先 我希望 可能要 咱们得 各位 重点是 事实上 人家 后来 就是 首要的是 现在 在这里 当然是 一般来说 那时候 事实上还是 最后 我们也 大家要 与此同时 周围 目前 有时 他们需要 实际上 已经 目前正在 大家不妨 公司准备 以后会 都 每个人要 当时我们 还有很多 领导要求 咱们会 在座的 主要还是 就算是 还是 其实是 新来的'.split()
FUNCTION='每个 每周 每天 每人 每次 每年 每位 各个 全部 每一个 各种 每月 所有 目前 先 也 还 才 就 再 也会 也要 正在 开始 计划 准备 是 在 以 有 都 需要 可以 可能 然后 所以 就是 给 作为 针对 凭借 通过 为了 关于 由于 按照 从 主要 还是 另外 根据 尤其 更加 不过 总体上 同时 这里 目前的 接下来的 最初的 这样的'.split()
DETERMINER='这种 这边 这次 这些 这样 这个 这一块 这个时候 那种 那时候 那边 那些 那么 这样子 这样的 各位 咱们 我们 他们 还有 因此 听到 自己 我自己 差不多 也许 应该 也是 认为'.split()
LEGIT='每每 年年 天天 恰恰 突然间 刚刚 处处 往往 家家户户 断断续续 赶紧 逐个 一个一个 一条一条 一步一步 一声声 一份份 批批 真真切切 真真 真的是 本本 卷卷 妹妹 隐隐 息息相关 人来人往 爸爸 多多少少 多多 刚上去上去 是不是 改改 看看 想一想 想想 学学 说说 哥哥 老老实实 试一试 尝试尝试 研究研究 分析分析 看一看 想想办法 天天 每个班每个班 开开心心 有有利的一面 是是非非 在在座的朋友 当然 还有有关的 发展发展 阵阵 逐步逐步 一页页 一个个 一只一只 走走停停 一家一家 这里这里 不不 对对 好好 先先后后 从从容容 实打实 应该应该'.split()
ENDING='的办法 的时候 的事情 的问题 是很有意义的 当中的内容 在这里 的一个问题 方面的情况 这种情况 的人 这个环节 这一点是很关键的 往后看 一个基本思路'.split()
PREDICATE='了解 学习 促进 参加 处理 调整 达到 安排 讨论 改进 调研 提供 完成 联系 统筹 争取 解决 介绍 包括 指导 组织 实现 做到 总结 研究 关注 发挥 准备 开展 帮助 借助 发起 创造 采用 知道 申请 坚持 相信 合作 完善 从事 推进 根据 保障 参与 考虑 进行 发现 专门 保证 越来越 格外 非常 大概 一般 及时 充分 继续 肯定 确定'.split()


def mixed(side,pool,lines):
    rng=random.Random(SEED+(side=='valid'))
    base=generate(side,pool,lines)
    natural=[s for s in lines if 12<=len(s)<=68 and not original.GUARD.search(s)]
    choice=rng.choice
    def sample():
        if rng.random()<.54:return base()
        kind=rng.randrange(19)
        noun=choice(pool.nouns)
        person=choice(PEOPLE)
        prefix=choice(('',choice(INTRO)+'，',choice(BRIDGE)+'，',choice(natural)+'，',person,person+choice(ADV),choice(ADVERB)))
        ending=choice(('。','。','，'+choice(original.END)+'。','，'+choice(ADV)+choice(ACTION)+noun+'。'))
        where=choice(('',choice(INTRO)+'，',choice(PEOPLE)+choice(ADV)+'，'))
        tail=choice(PREDICATE)+noun+choice(ENDING)+ending
        if kind<7:
            if kind==0:
                speaker=choice(PEOPLE)
                pivot=choice([noun,choice(PEOPLE)])
                x=where+speaker+choice(RELATION)+pivot+choice(('','，','，呃，'))+pivot+choice(RELATION)+speaker+ending
            elif kind==1:
                x=where+person+choice(ADV)+choice(LEGIT)+tail
            elif kind==2:
                verb=choice(ACTION+PREDICATE)
                x=prefix+verb+verb+choice((noun,'看','吧','一下','就行了','再说','的事情','就好了','也没坏处','还是好的'))+ending
            elif kind==3:
                x=prefix+choice(original.QUEST)+choice(('，','。','？',''))+choice(('嗯','嗯嗯','呃','呃呃'))+choice(('。','，好的。','，明白了。','，是的。','，我试试。'))
            elif kind==4:
                x=prefix+choice(('学他讲','他说的是','喊了声','正在发','听到','模仿','举个例子','发出了','老师说','她说','我答应','再次说'))+choice(('，','。','：',''))+choice(('呃','呃呃','嗯','嗯哼'))+choice(('。','，'+tail,'了一声。','这个音。'))
            elif kind==5:
                w=choice(FUNCTION+DETERMINER+PREDICATE+[noun])
                x=prefix+w+choice(('，','，呃，',''))+w+choice(('的确','才是','肯定要','就是','是说','是什么','绝对','什么呀','原来的意思','不是','本身','只是','也不见得'))+tail
            else:
                x=choice(natural)
            return 'lexical_guard',0,x,[KEEP]*len(x)
        chunks=[]
        def stay(s):
            if s:chunks.append((KEEP,s))
        def repeat(head,n,pause=''):
            chunks.extend(((OUT,head[:n]),(CUE,pause),(NEW,head)))
        def filler(head,pause='，'):
            chunks.extend(((OUT,'呃'),(CUE,pause),(NEW,head[:1])))
            stay(head[1:])
        mode=1
        category='nested'
        if kind in (7,8):
            stay(prefix)
            w=choice(FUNCTION)
            repeat(w,len(w))
            stay(choice((noun+'。',tail,person+tail)))
            category='function'
        elif kind in (9,10):
            stay(prefix+choice(ADVERB))
            w=choice(DETERMINER+PREDICATE+ACTION)
            repeat(w,1)
            stay(noun+choice(ENDING)+ending)
            category='word_onset'
        elif kind in (11,12):
            stay(prefix+choice(ADVERB))
            w=choice(PREDICATE+ACTION)+choice(('了','的','这','这个','到','他们的','一些','一个','起来','这些'))
            pause=choice(('','','，','，呃，'))
            repeat(w,len(w),pause)
            stay(noun+choice(ENDING)+ending)
            mode=3 if pause else 1
            category='predicate'
        elif kind==13:
            t=choice(natural)
            places=[i for i in range(0,len(t)-4) if re.match('[一-鿿]{4}',t[i:]) and not re.search('[没不别勿一二两三四五六七八九十]',t[i:i+3])]
            if not places:return
            i=choice(places)
            size=choice((2,3,4))
            stay(t[:i])
            pause=choice(('','','，','，呃，'))
            repeat(t[i:i+size],choice((1,size,size)),pause)
            stay(t[i+size:])
            mode=3 if pause else 1
            category='interior'
        elif kind==14:
            stay(prefix+choice(ADVERB))
            w=choice(FUNCTION)
            repeat(w,len(w))
            stay(noun+'，')
            w=choice(INTRO+DETERMINER)
            repeat(w,choice((1,len(w))),choice(('','，')))
            stay(tail)
            mode=4
        elif kind==15:
            stay(prefix+choice(ADVERB))
            filler(noun,choice(('，','')))
            stay(choice(ENDING)+'，')
            w=choice(PREDICATE+DETERMINER+INTRO)
            repeat(w,choice((1,len(w))))
            stay(tail)
            mode=4
        elif kind==16:
            stay(prefix+choice(ADVERB))
            w=choice(PREDICATE+FUNCTION)
            repeat(w,choice((1,len(w))))
            stay(noun+'，')
            filler(tail)
            mode=4
        elif kind==17:
            stay(prefix)
            filler(person)
            stay(choice(ADVERB)+'，')
            filler(tail)
            mode=2
            category='spaced_filler'
        else:
            stay(prefix+tail[:-1])
            chunks.extend(((OUT,'，呃'),(NEW,'。')))
            category='trailing_filler'
            mode=2
        x,tags=annotate(chunks)
        assert render(x,tags)==''.join(v for k,v in chunks if k in (KEEP,NEW))
        return category,mode,x,tags
    return sample


def create(work,parent,target):
    # No reference or held-out row enters generate(). Compare only hashes
    # against earlier splits and censored identities.
    from turnaudit19 import panels
    avoid=set().union(*panels(work,parent).values())
    avoid.update(h(r['expected']) for p in ('speech19','aishelltrain','sessions19') for r in data(work,p))
    earlier=load(work/'smoothB/registry.json')
    first=load(work/'smoothA/registry.json')
    examples={};registry={};info={};counts={}
    for side,proof,pool,lines,trace in corpus(work,parent):
        block=set(earlier['train'if side=='valid'else 'valid'])|set(first['train' if side=='valid'else 'valid'])|avoid
        sample=mixed(side,pool,lines)
        items=examples[side]=[]
        stats=counts[side]=Counter()
        info[side]=trace
        own=set()
        seen=set()
        size=15200 if side=='valid' else 254400
        for i in range(size*15):
            if len(items)==size:break
            x=sample()
            if not x:continue
            group,mode,text,tags=x
            if not 7<=len(text)<=94 or not re.fullmatch('[一-鿿，。！？、：；…]+',text):continue
            y=render(text,tags)if mode else text
            a,b=h(text),h(y)
            if mode and (a==b or NEW not in tags):continue
            if a in seen or a in block or b in block:continue
            seen.add(a);own.update((a,b))
            items.append([text,mode,tags])
            stats[group]+=1
        print(side,len(items),dict(stats),flush=True)
        assert len(items)==size
        avoid.update(own)
        registry[side]=sorted(own)
    assert not set(registry['train'])&set(registry['valid'])
    target.mkdir(exist_ok=False)
    save(target/'examples.json',examples)
    save(target/'registry.json',registry)
    save(target/'manifest.json',dict(seed=SEED,sha=digest(target/'examples.json'),registry=digest(target/'registry.json'),
         source=proof,groups=info,sizes={k:len(v)for k,v in examples.items()},counts=counts,
         sourceCode={k:digest(Path(__file__).with_name(k+'.py'))for k in ('reentrybank19','smoothbank19','fluentpairs19',
                'turnpairs19','turnspan19','turnaudit19','dataset19')}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    work,parent,target=map(Path,sys.argv[1:4])
    create(work,parent,target)
