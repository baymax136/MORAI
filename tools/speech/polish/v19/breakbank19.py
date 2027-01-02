"""Learn interrupted words from the training days only.

An incomplete word or governing phrase often recurs at its original
position after a pause. Train a reversible alternative plan using both
real contexts (without inferred annotations) and generated examples.
Contrast natural distributive expressions, names and object/subject
boundaries with false starts that have matching continuations.
"""
from pathlib import Path
from collections import Counter
import random,re,sys
from field19 import data,h,load,save,digest
from turnspan19 import KEEP,OUT,CUE,NEW,render,annotate
from turnpairs19 import corpus
from smoothbank19 import original,generate,INTRO,ACTION,ADV,PEOPLE,VERB,RELATION,BRIDGE,EMPH
from reentrybank19 import mixed,PREDICATE,ADVERB,DETERMINER,LEGIT,FUNCTION,ENDING

SEED=937197
LINK='以 先 再 也 就 还 会 能 已经 可以 要 是 和 给 在 开始 有 向 对 每个 每一位 每年 每周 每次 每位 每天 各个 不同的'.split()
BIND='之前 以后 之后 中间 后面 前面 的时候 的问题 的事情 的话 的同学 的人员 的老师 的情况 为基础 为主题 为目标 为方向 为核心 为代表 为依据 为主 期间 时间'.split()
PIVOT='需要的 更加的 确定了 建立了 拿到了 觉得这几个 希望这个 我们得 你觉得 咱们的 一定要 把我们的 如何做好 解决了 应该是 我的这个 主要是 首先要 这是 按照这个 对于这个 关于他的 你们的这些 负责给 做到了 同意这个 关于这些 研究出 经过了 实施了 尤其是 我们在 现在的'.split()
MARK=re.compile('|'.join(sorted(set(LINK+PREDICATE+ACTION+INTRO+DETERMINER+FUNCTION+PIVOT+BRIDGE+ADVERB),key=lambda s:(-len(s),s))))
HARD='先先后后 就就业 就就学 以以往 以以前 以以后 以以色列 在在场 由由于 有有关 有有利的 有有趣的 有有用的 希望希望小学 对对方 和和平 给给过 再再见 从从前的 跟跟踪 会会议 哥哥 年年 但但凡 好好 每每 先先去的那个人 刚刚自己 学学习委员 进行进行曲 一步一步 一个一个 一遍一遍 认认真真 研究研究 学习学习 参加参加'.split()


def additional(side,pool,lines):
    rng=random.Random(SEED+int(side=='valid'))
    first=mixed(side,pool,lines)
    more=generate(side,pool,lines)
    natural=[s for s in lines if 9<=len(s)<=80 and not original.GUARD.search(s)]
    locations=[]
    for x in natural:
        for p in MARK.finditer(x):
            i,j=p.span()
            if re.match('[一-鿿]{2,}',x[j:]) and p[0][0]!=x[j] and (not i or x[i-1]!=p[0][0]):
                locations.append((x,i,j))
    pick=rng.choice
    def sample():
        k=rng.randrange(26)
        if k<9:return first()
        if k<14:return more()
        noun=pick(pool.nouns)
        person=pick(PEOPLE)
        verb=pick(PREDICATE+ACTION)
        pre=pick(('',pick(ADVERB),person,person+pick(ADV),pick(INTRO)+'，',pick(natural)+'，'))
        tail=pick(('。','，'+person+verb+noun+'。',pick(ENDING)+'。','，'+pick(natural)))
        pause=pick(('','','','','，','，呃，','，'))
        if k<17:
            word=pick(PEOPLE+[noun]+LINK+PREDICATE)
            x=pick((pre+pick(HARD)+noun+tail,pre+word+pause+word+pick(EMPH)+tail,
                    person+pick(RELATION)+word+pause+word+verb+noun+tail,pick(natural),
                    pre+pick(LEGIT)+verb+noun+tail,
                    pre+pick(RELATION)+word[0]*2+verb+noun+tail))
            return 'context_control',0,x,[KEEP]*len(x)
        if k<21:
            x,i,j=pick(locations)
            prefix=x[:i]
            head=x[i:j]
            rest=x[j:]
            size=pick((len(head),len(head),1))
            kind='train_lexeme'
        elif k==21:
            head=pick(LINK)
            prefix=pre+person
            rest=pick((verb+noun,noun+pick(BIND),pick(ADV)+verb+noun))+tail
            pause=''
            size=len(head)
            kind='function_echo'
        elif k==22:
            head=pick(PREDICATE+ACTION+DETERMINER+BRIDGE)
            if len(head)<2 or head[0]==head[1]:return
            prefix=pre+pick(VERB+ADV)
            rest=noun+tail
            size=1
            pause=''
            kind='interrupted_syllable'
        elif k==23:
            head=pick(PIVOT)
            prefix=pre
            rest=pick((verb+noun,noun+pick(BIND),pick(ADV)+noun))+tail
            size=len(head)
            kind='governor'
        elif k==24:
            head=pick(PIVOT+ACTION)+noun
            prefix=pre+person
            rest=pick(ENDING)+tail
            size=len(head)-1
            pause=pick(('，','，呃，'))
            kind='interrupted_phrase'
        else:
            head=pick((noun,pick(PREDICATE),pick(ADV)))
            prefix=pre+pick(VERB+ADVERB)
            rest=pick(BIND)+tail
            size=len(head)
            kind='left_binding'
        if re.search('[零一二三四五六七八九十两没不别]',head[:size]):return
        x,tags=annotate([(KEEP,prefix),(OUT,head[:size]),(CUE,pause),(NEW,head),(KEEP,rest)])
        assert render(x,tags)==prefix+head+rest
        return kind,3 if pause else 1,x,tags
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
        sample=additional(side,pool,lines)
        items=examples[side]=[]
        stats=counts[side]=Counter()
        info[side]=trace
        own=set()
        seen=set()
        size=16000 if side=='valid' else 273600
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
         sourceCode={k:digest(Path(__file__).with_name(k+'.py'))for k in ('breakbank19','reentrybank19','smoothbank19','fluentpairs19',
                'turnpairs19','turnspan19','turnaudit19','dataset19')}))


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    work,parent,target=map(Path,sys.argv[1:4])
    create(work,parent,target)
