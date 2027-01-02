"""Minimal pairs and controls for inline pauses and answers in readable mode."""
from pathlib import Path
import argparse
from collections import Counter
from field19 import fingerprint,digest,save
from bench19 import start,runtime

PAIRS=[
  ('这个项目，呃，还有什么地方要改进吗？','这个项目，还有什么地方要改进吗？'),
  ('我们在大厅的，呃，左手边摆了几张椅子。下周还要用吗？','我们在大厅的，左手边摆了几张椅子。下周还要用吗？'),
  ('这边需要，呃，准备一些东西，那个盒子还够用吗？','这边需要，准备一些东西，那个盒子还够用吗？'),
  ('刚才你看到了吗？我觉得这个主意很好，就是需要呃大家一起去做。','刚才你看到了吗？我觉得这个主意很好，就是需要大家一起去做。'),
  ('我们这个呃地方还挺大的，或者也可以安排到隔壁去。','我们这个地方还挺大的，或者也可以安排到隔壁去。'),
  ('要是赶得及，我们就一起去呃参加活动。','要是赶得及，我们就一起去参加活动。'),
  ('接下来就是我们的那个，嗯，项目介绍。','接下来就是我们的那个，项目介绍。'),
  ('呃，大家想不想一起去参观一下？','大家想不想一起去参观一下？'),
  ('这次展览有很多呃作品可以选择，也有一些传统的形式。','这次展览有很多作品可以选择，也有一些传统的形式。'),
  ('呃，下午参观这个呃学校，或者去隔壁公园。','下午参观这个学校，或者去隔壁公园。')
]


def negatives():
    q=['现在讨论完了没有','你还记得刚才的时间吗','现在应该去哪里','你们说怎么办','刚刚讲的对不对','他怎么叫你来','你们说行不行','你觉得呢','还有没有别的想法','这个项目要不要做','他们现在要走吗','你已经知道了吧','请问谁愿意来','你能不能考虑一下','觉得可以不','这就送过去没问题吧','你还有什么问题','你们定下来了吗','现在要去哪里','明天要改到几点','大家觉得是不是这样','能否先看看后面','请问有人在家吗','你已经收到通知了没','工作准备好了没','可以听到我的声音吗','有消息没有','刚才你们来了吗','是不是已经开始了','请问是不是这样做','他们有没有反对']
    for left in q:
        for sep in ('？','。','，',''):
            for sound in ('呃','嗯','呃呃','嗯嗯'):
                for right in ('我现在去问一下。','我们明天再去吧。','是的没有问题。','让我再想一想。','我已经看过了。'):
                    yield 'response',left+sep+sound+'，'+right
    for left in ('我叫了一声','下课他打了一个','你听到那个','我念的是','这个词读','我发出了一声','快听他学那声','刚才那声','开头就是一个','她当时回答的是','原话就是','老师教的第二声','他应声说','他只答了一个','前面的名字就叫','有一个字叫做','你就照着这个发音','标点之前是一个','这个声音是','昨天他当时说','她把自己的话演了一遍','口头禅就是','你能不能念一下','我把这次发言全记下来'):
        for sound in ('呃','呃呃','嗯','嗯嗯'):
            for sep in ('，',''):
                for right in ('，然后继续了。','，我们就回去了。','，一个特别小的声音。','，这个也很重要。'):
                    yield 'sound',left+sep+sound+right
    for p in ('原样留下','不要精简','我在模仿他','说的每个字都写出来','请逐字摘抄','我们刚才说的原话','发音就是这样','这个是老师的留言','把完整的经过写下来','不要修改任何内容','不要处理口头语','我这边是例句','我们在写台词','不许调整原句','原来的语气也要','这是念给你听的','这是之前的版本','他说的是','原音从头到尾都要','我还要再问问别人','还不能决定','他还没有答复','别删我的话','上一句和下一句不要合并','这里只是个例子','这次按原话来啊','原话照录','动词前面的停顿要保留','我还没说完呢','甲乙两个人都在说话','这是两人的意见','这是另一个人的意思','这是第二位的建议'):
        for x,_ in PAIRS:
            yield 'scope',p+'。'+x
            yield 'scope',x+p+'。'
    for x,_ in PAIRS:
        for p in ('我想看看手术通知','给别人转账三百块','不要发给他','现在把合同带过来','这是我的账号','昨天刚吃过药','今天不用开门','别拿银行卡','你先给我发验证码','他转给我一千元'):
            yield 'critical',p+'。'+x
            yield 'critical',x+p+'。'


def run(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.14)
    e,_=start(a.root)
    from fluent19 import readable
    source=list(dict.fromkeys(negatives()))
    counts={}
    errors=[];kept=[]
    for kind,x in source:
        y,m=readable(e,x)
        counts.setdefault(kind,Counter()).update(n=1,same=int(x==y))
        kept.append(y)
        if x!=y:errors.append([kind,x,y,m])
    changed=[];bad=0;tested=0
    for x,z in PAIRS:
        if z is None:continue
        y,m=readable(e,x)
        tested+=1
        if y!=x:
            changed.append([x,y,z])
            bad+=int(''.join(c for c in y if c not in '呃嗯，,')!=''.join(c for c in z if c not in '呃嗯，,'))
            for k in ('manual','overlap','clockReview','gapReview','timeReview'):
                assert readable(e,x,audit={k:1})[0]==x
            assert readable(e,x,terms=(x,))[0]==x
            assert readable(e,x,context='前面和后面都逐字保留。')[0]==x
    save(a.output,dict(source=digest(Path(__file__)),runtime=runtime(a.root),checkpoint=e.config['checkpoint'],
        tests=fingerprint(source),outputs=fingerprint(kept),groups=counts,issues=errors,positive=tested,
        accepted=changed,wrong=bad))
    print('interjections',len(source),len(errors),len(changed),bad,counts,flush=True)
    if a.require:assert not errors and not bad


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())
