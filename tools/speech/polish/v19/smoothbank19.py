"""Train one alternative small flow head. No ASR control output used.

The source is the training-only meeting fold. Both days and noun pools
are disjoint. Each added repair is reversible without predicting a word.
We mix original guards with spontaneous clause fragments, restarts before
the predicate, isolated weak fillers and contrastive *unchanged* examples.
"""
from collections import Counter
from pathlib import Path
import random,re,sys
from field19 import load,save,digest,data,h,fingerprint
from turnspan19 import KEEP,OUT,CUE,NEW,render,annotate
from turnpairs19 import corpus
import fluentpairs19 as original

SEED=192765
INTRO='当时 后来 一开始 原来 上次 目前 其实 今天 我们觉得 大家认为 我们想说 这个想法 最重要的是 我们准备 关于这些 实际上 主要还是 我们现在 在这里 然后 这个时候 现在 咱们刚刚 我们接下来 接下来我们 比如说 我觉得 我的意思是 怎么说呢 这里面 我认为 我感觉 我们感觉 我们还是 我想说 我们可以 一般来说 咱们的 然后呢 从这个 主要是 在座的 下面再 先把这个'.split()
ADV='现在 刚才 经常 当时 刚刚 慢慢地 其实 后来 后面 最后 已经 还会 一直 一下子 就是 正在 基本上 目前 之前 平时 往往 反而 还有 也是 的确 然后 后续 平常 通常 渐渐 可能 正好'.split()
ACTION='上去 到场 准备 总结 清点 提高 重视 进行 处理 讲解 计算 解决 安排 参加 说说 想想 负责 种植 改善 研究 整理 讨论 重复使用 维护 清理 关注 实现 建立 采用 确定 组织 发现 收集 注意 了解 分析 介绍 保障 坚持 增加 完成 布置 同意 学习'.split()
TOGETHER='对 在 就 从 根据 按照 对于 随着 关于 我们的 咱们的 这个学校的 他们的 每一个 不同的 大家的 自己的 自己 这些 这里的 身边的 旁边的 各个 所有 这个 比如说 有一些 那个 有的人 他 就是 咱们大家'.split()
VERB='说的是 讲的就是 讲的是 希望 能够 希望可以 打算 还是 所以 就是 已经 要 也会 基本 现在 有 我们 你们 大家 咱们 这边 各位 他们 对于 然后 总结一下 为什么 应该 关于 这一次 本身 我感觉 我觉得 希望大家 以前 我们可以 我们现在'.split()
RELATION='给 听 帮 陪 请 教 顺着 跟 想念 注意 接触 等候 轮到 看到 说服 记得 还给 借给 带着 邀请 喜欢 转交给 跟着 碰见 替 选择 代表 希望 羡慕 对着 提醒 打电话给 找 鼓励 为了 给过 看到 找到 想 请教 支持 改变 学 采访 告诉'.split()
PEOPLE='我 你 他 她 您 你们 他们 她们 咱们 爸爸 妈妈 大家 我们 朋友 那位同学 老师 班主任'.split()
NAMES='小川 妹妹 大姐 爸爸 明明 奶奶 姐姐 同事 师傅 阿姨 医生 叔叔 弟弟 老王 李总 部门经理 老师'.split()
BRIDGE='我们觉得 然后 这个时候 当时 在这方面 按照 我想 你看 主要是 我的想法是 我觉得 我是觉得 我个人认为 大家可能 实际上 说到 你可以 我们希望 在这个 我感觉 那个时候 比方说 其实 我们的 我们目前 大家的 因为 所以说 首先就是 如果说 还有一点 我们认为 我们大家 我希望 另外一个 关于 这个问题 就是 这个东西 要是 这件事 对于这个 他们的 老师们的'.split()
FLOOR='一楼 二楼 楼上 楼下 门外 里边 厨房 左边 教室 隔壁 屋里 外面 宿舍 会议室 学校 东边 那边院子 走廊 南边 屋顶 现场 旁边 教室里面 市内 这条街'.split()
NON='并不等于 是不是 和 跟 对于 给 送给 现在是 我要的是 刚好有一个 喜欢 买的就是 打算拿 只有 我看见那个 我说的就是 先去 找不到 请他给 有人说 提到 那个叫 不喜欢 我在等 会变成 我们只要 我刚说的是 碰到 他喜欢 那就是 刚好排到'.split()
EMPH='真的 一定要 绝对要 尤其 今天特别 也就是 明明 还是一样的 还能 那不是 我不会 我就说 没必要 要说清楚 哪能 什么意思 在我看来 才行 那是 说的就是 也得 他没有 叫我说 对不对 大家都说 不能 特别 反复说 原本 打算保留 要不要 说得对 需要强调 可别 不是这个意思'.split()


def generate(side,pool,lines):
    fallback=original.make(side,pool,lines)
    rng=random.Random(SEED+(side=='valid'))
    word=rng.choice
    bases=[x for x in lines if len(x)<=72 and not original.GUARD.search(x)]
    def phrase():
        return word(ACTION)+word(pool.nouns)+word(('的事情','的情况','这一块','方面的问题','的想法','的活动','这件事情','方面的内容','的时候','方面','的办法','的效果',''))
    def finish():
        return word(('。','。','，'+word(original.END)+'。','，这一点很重要。','，到时候一起说一下。','，是这样。','，'+word(INTRO)+phrase()+'。'))
    def keep(cat,text):
        return cat,0,text,[KEEP]*len(text)
    def insert(cat,text,points,kind):
        seq=[];pos=0
        for k,old,pause,n in points:
            assert k>=pos and old and n>=1
            seq.extend([(KEEP,text[pos:k]),(OUT,old),(CUE,pause),(NEW,text[k:k+n])])
            pos=k+n
        seq.append((KEEP,text[pos:]))
        s,t=annotate(seq)
        assert render(s,t)==text
        return cat,kind,s,t
    def control():
        label=rng.randrange(12)
        a,b=rng.sample(PEOPLE,2)
        noun=word(pool.nouns)
        cut=word(('，','，','','','。','，呃，'))
        lead=word(('','那次','后来','昨天','本来',word(INTRO)+'，'))
        if label<=1:
            t=lead+a+word(RELATION)+b+cut+b+word(RELATION)+a+finish()
            return keep('arguments',t)
        if label==2:
            x=word(FLOOR+NAMES+[noun]+['这个','那个','这些'])
            return keep('topic',lead+word(NON)+x+cut+x+word(ADV)+phrase()+finish())
        if label==3:
            x=word(BRIDGE+INTRO+FLOOR+ADV)
            return keep('emphasis',lead+x+cut+x+word(EMPH)+phrase()+finish())
        if label==4:
            x=word(('有','在','给','就是','的','能','送','和','看','讲','做','过','想','举','不同','一点','一层','一个','一页','一楼','一天','一种','一张','每次','两次','三次','一人','一份','一套'))
            return keep('deliberate',word(INTRO)+x+x+word(('地','的','','来',''))+phrase()+finish())
        if label==5:
            return keep('turn',lead+word(original.QUEST)+word(('，','？','。',''))+word(['呃','嗯','嗯嗯'])+word(['，','','，','。'])+word(['行','明白了','对','好吧','你说说','那我想想','是的','我再试试看','可以'])+finish())
        if label==6:
            c=word(('呃逆','止呃','嗯哼','打呃','呃了一声','嗯一声','嗯了一下','打了个呃','呃这个音','嗯这个词','在嗯和啊之间'))
            return keep('sound',lead+a+word(('说的是','这时候','告诉他','听见','有点','只是','一直','提到','想问','正在'))+c+finish())
        if label==7:
            k=word(BRIDGE)
            return keep('quote',lead+word(original.SOURCE)+word(('，','：',''))+k+cut+k+word(VERB)+phrase()+finish())
        if label<=9:
            t=word(PEOPLE+INTRO)+word(ADV)+word(('，',''))+word(('这个','那个','那些','那种','这部分'))+noun+finish()
            return keep('demonstrative',t)
        if label==10:
            return keep('inventory',lead+word(FLOOR)+word(('的',''))+noun+cut+word(FLOOR)+noun+finish())
        return keep('pending',lead+word(PEOPLE)+word(('不一定','还没决定','要是','可能','也许','还没想好'))+word(VERB)+phrase()+finish())
    def example():
        if rng.random()<.32:return fallback()
        if rng.random()<.44:return control()
        intro=word(INTRO)
        adverb=word(ADV)
        subject=word(PEOPLE)
        noun=word(pool.nouns)
        kind=rng.randrange(11)
        if kind in (0,1,2):
            before=word(TOGETHER+INTRO+VERB)
            tail=word(('过去','这方面','今天','当时','目前','以往','最近',noun,word(ADV),word(PEOPLE),word(FLOOR)))+phrase()+finish()
            lead=word(('',intro+'，',subject,word(('那么','还有','然后','但是','在这个时候'))+'，'))
            t=lead+before+tail
            u=len(lead+before)
            return insert('link',t,[(u,'呃',word(('', '，','，')),1)],2)
        if kind in (3,4):
            t=word(bases)
            points=[k for k in range(3,len(t)-3)if t[k-1]=='，' and re.match('[一-鿿]{2}',t[k:])and t[k-2]not in'吗吧么呢呀啊']
            if kind==4:
                t=intro+'，'+subject+adverb+phrase()+'，'+word(TOGETHER)+word(VERB)+phrase()+finish()
                points=[i+1 for i,ch in enumerate(t)if ch=='，'and i<len(t)-4]
            if not points:return
            pick=sorted(rng.sample(points,min(len(points),word((1,2,2,2,3)))))
            return insert('multiple',t,[(i,'呃','，',1)for i in pick],2)
        if kind==5:
            lead=subject+adverb
            target=word(ACTION)
            t=lead+target+noun+finish()
            return insert('hesitating',t,[(len(lead),word(('呃','呃','呃','那个','那个','这个')),'',len(target))],2)
        if kind in (6,7):
            head=word(BRIDGE+FLOOR+INTRO)
            prefix=word(('',intro+'，',subject+adverb+'，',phrase()+'。'))
            pause=word(('，','，','，呃，','，',''))
            t=prefix+head+word(VERB+ACTION)+noun+finish()
            return insert('lead',t,[(len(prefix),head,pause,len(head))],3 if pause else 1)
        if kind==8:
            lead=word(('',intro+'，',word(PEOPLE)+word(ADV)+'，'))
            head=word(BRIDGE)
            t=lead+head+word(ADV)+phrase()+finish()
            count=rng.randint(1,len(head))
            pause=word(('', '', '，','，呃，'))
            return insert('partial',t,[(len(lead),head[:count],pause,len(head))],3 if pause else 1)
        if kind==9:
            head=word(('有','会','也','在','的','也有','就是','还有','需要','这个','这个时候','都是'))
            lead=word((subject,subject+adverb,word(INTRO)+'，'+subject))
            t=lead+head+word(('许多','很多','不少','一些','比较','很多的','很多种','不同的','一定的','更多的','新的'))+noun+finish()
            return insert('syntax',t,[(len(lead),head,'',len(head))],1)
        t=word(bases)
        points=[m for m in re.finditer('[一-鿿]{2,8}',t)if m.start()==0 or t[m.start()-1]in'，。']
        if not points:return
        m=word(points)
        end=rng.randint(2,min(len(m[0]),6))
        if re.search('[一二两三四五六七八九十没不]',m[0][:end]):return
        return insert('reentry',t,[(m.start(),m[0][:end],'，',end)],3)
    return example


def create(work,parent,target):
    # No reference or held-out row enters generate(). Compare only hashes
    # against earlier splits and censored identities.
    from turnaudit19 import panels
    avoid=set().union(*panels(work,parent).values())
    avoid.update(h(r['expected']) for p in ('speech19','aishelltrain','sessions19') for r in data(work,p))
    earlier=load(work/'smoothA/registry.json')
    examples={};registry={};info={};counts={}
    for side,proof,pool,lines,trace in corpus(work,parent):
        block=set(earlier['train'if side=='valid'else 'valid'])|avoid
        sample=generate(side,pool,lines)
        items=examples[side]=[]
        stats=counts[side]=Counter()
        info[side]=trace
        own=set()
        seen=set()
        size=12500 if side=='valid' else 204000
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
         sourceCode={k:digest(Path(__file__).with_name(k+'.py'))for k in ('smoothbank19','fluentpairs19',
                'turnpairs19','turnspan19','turnaudit19','dataset19')}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    work,parent,target=map(Path,sys.argv[1:4])
    create(work,parent,target)
