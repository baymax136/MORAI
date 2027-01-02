"""Long dictation controls and mixed cases for voluntary readable mode.

No examples are used as training data. Preserve each newline, the object
of a preceding verb, independent replies, role boundaries and literal text.
"""
import argparse,re
from pathlib import Path
from collections import Counter
from field19 import save,digest,fingerprint
from stressflow19 import PRONOUN,PREDICATE,PHRASE,CONTEXT,CRITICAL,REPEAT,NAME,YES
from bench19 import start,runtime

SETUP='散会以后，咱们先去外面走一走。'
REVISION=[
    ('背景用蓝色，不对，改成米色。','背景用米色。'),
    ('会议放在周二，不对，改到周三。','会议放在周三。'),
    ('地点选南门，不对，换成东门。','地点选东门。')]
START=[
    ('我觉得，我觉得分组更方便一些。','我觉得分组更方便一些。'),
    ('我们现在，我们现在已经准备好了。','我们现在已经准备好了。'),
    ('呃，下午大家可以去公园。','下午大家可以去公园。'),
    ('我我觉得这个主意不错。','我觉得这个主意不错。')]
STOP='这只是转述 并不是我的意思 这是同事的建议 我是在引用原话 还没有定 先前的那个也要保留 前一种当作备选 前面的话同样有效 原来的意见照旧 两版暂时都要 我还没想好 第一次的情况要一起写 改回刚才那个方案 先不要动 听我念下一句 他可能没听见 例句如下 后面是对话 我说的是两种方案 他也说了一句 录下来给大家学 还在商量到底怎么办 上面那个才算数 没说一定要用第二个'.split()
FENCE=('甲：','乙，','男声，','嘉宾：','另一位，','采访，','说话人，','她回答，','主持：','旁白，','同事说，','他说，')
REPLY='嗯，好的。 嗯嗯，我明天再来。 嗯，我知道。 呃，我想买一盆紫罗兰。 呃，我们明天下午再讨论一下。'.split()


def controls():
    for v in PREDICATE:
        for i,x in enumerate(PRONOUN):
            y=PRONOUN[(i+3)%len(PRONOUN)]
            for gap in ('','，','。\n'):
                yield 'role',SETUP+'\n'+y+v+x+gap+x+'再陪'+y+'一起走回去。'
    for phrase in [a for a,b in START+REVISION]:
        for group,words in list(CONTEXT.items())+[('critical',CRITICAL)]:
            for t in words:
                yield group,t+'。\n'+phrase
                yield group,phrase+'\n'+t+'。'
        for role in FENCE:
            yield 'quoted',SETUP+'\r\n'+role+phrase
        for v in ('请逐\n字写下','请不要改\n动','原\n话如下','请照\n抄','第一\n版如下','发言\n人如下','这段不要\n修改','忠实记\n录'):
            yield 'split',v+'。\n'+phrase
    for a,b in REVISION:
        for t in STOP:
            yield 'disputed',a+'\n'+t+'。'
            yield 'disputed',t+'。\n'+a
        for c,d in REVISION:
            if a!=c:yield 'competing',a+'\n'+c
        yield 'split',SETUP+'\n'+a.replace('不对','不\n对')
        yield 'split',SETUP+'\n'+a.replace('不对','\n不对')
    for q in YES:
        for end in ('？','。',''):
            for part in REPLY:
                yield 'answer',q+end+'\n'+part
    for part in REPEAT:
        yield 'lexeme',SETUP+'\n'+'这件事要'+part+'想想再做。'
    for person in NAME:
        yield 'name',SETUP+'\n'+person+'今天也想出去走一走。'
    for first in ('我觉得','我们认为','这个问题','我们这次','比如说','我的意思是'):
        for second in ('真的不能这么办。','确实要这样处理。','特别重要。','不是这么做的。'):
            yield 'emphasis',first+'，'+first+second+'\n'+SETUP
    for part in ('就就业的方向做报告','见到他他很高兴','给他，他再拿回来','帮我，我再帮她','我在等你你先别走','他先谢谢我我再谢谢他',
            '重复的话全部留下','我就喜欢这个这个给我留着','我们都有这些这些是大家的','每个人一个一个往里走','你不要替我我能行',
            '我刚好叫我我','同志们，同志们，同志们','我们要认真认真再认真','弟弟弟妹都来吃饭','他嗯了一声','可别迁就就业困难的人',
            '我先打呃，然后继续打呃','刚才那种是呃逆','那那边的呢','诗里两个我字都要写','为你你该高兴才是'):
        yield 'boundary',SETUP+'\n'+part+'。'


def positives():
    for i,(x,y)in enumerate(START):
        yield 'lead',x+'\n'+SETUP,y+'\n'+SETUP
        for a,b in REVISION:
            yield 'edit',x+'\r\n'+a,y+'\r\n'+b
            yield 'edit',a+'\n'+SETUP+'\n'+x,b+'\n'+SETUP+'\n'+y
        for u,v in START[:i]:
            yield 'repeat',u+'\n\n'+x,v+'\n\n'+y
    many='每到周末，我们都会沿着小河往前走一段，欣赏两岸的景色。春运结束以后，这一带似乎又恢复了往日的宁静。老街上的茶馆开门了，卖豆浆的小店也亮起了灯。巷子口已经有不少老人在那儿下棋。'
    for x,y in START:
        yield 'paragraph',many+x,many+y
        yield 'paragraph',many.replace('开门了','开始营业了')+x,many.replace('开门了','开始营业了')+y


def main(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.18)
    e,_=start(a.root)
    import fluent19 as f
    controls0=list(controls())
    checks=list(positives())
    bad=[];miss=[];scores={};out=[]
    def tally(g,key):
        scores.setdefault(g,Counter()).update(['n',key])
    for i,(g,t)in enumerate(controls0):
        y,m=f.readable(e,t)
        out.append(y)
        if t!=y or any(v for k,v in m.items() if 'fallback' in k.lower()):
            bad.append([g,t,y,m])
        tally(g,'identical' if y==t else 'edited')
        if i%500==499:print(i+1,len(bad),flush=True)
    protected=0
    for g,t,z in checks:
        y,m=f.readable(e,t)
        out.append(y)
        if y!=t:
            if z!=y or not m.get('flowPassage'):bad.append([g,t,y,z,m])
            assert re.findall('[\r\n]',t)==re.findall('[\r\n]',y)
            it=iter(t)
            assert all(c in it for c in y)
            for kwargs in [dict(terms=[t]),dict(context='请原样保留接下来这段话。'),dict(context='我们刚才说好逐字记录。')]+[
                dict(audit={k:1})for k in ('manual','gapReview','clockReview','timeReview','overlap','presence','hiddenSpeech','incompleteCheck','important')]:
                assert f.readable(e,t,**kwargs)[0]==t,(t,kwargs)
                protected+=1
        else:miss.append([g,t])
        tally(g,'exact' if y==z else 'miss')
    save(a.output,dict(source=digest(Path(__file__)),checkpoint=e.config['checkpoint'],runtime=runtime(a.root),
         tests=fingerprint([controls0,checks]),outputs=fingerprint(out),scores=scores,bad=bad,abstained=miss,guarded=protected,
         controls=len(controls0),positive=len(checks)))
    print(len(controls0),len(checks),len(bad),len(miss),protected,Counter(q[0]for q in bad))
    if a.require:assert not bad and len(miss)<=6


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Use assertions')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    main(p.parse_args())
