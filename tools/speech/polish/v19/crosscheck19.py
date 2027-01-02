"""Contrastive checks for accidental cross-speaker and cross-line repairs.

Authored development tests, with no material from the independent panel.
"""
from collections import Counter
import json,sys
from pathlib import Path


SLOTS=[
    ('晚茶准备','七份','九份','点心'),('我们','周六','周日','再去一次'),
    ('咱们下午','两点','三点','碰头'),('行李放在','东门','北门','旁边'),
    ('画框刷成','蓝色','黄色','吧'),('提前订','四张','五张','门票'),
    ('今天练习','六组','十组','深蹲'),('演出','五月九号','五月八号','开场'),
    ('散步从','南门','西门','开始'),('朋友选了','白色','红色','的包'),
    ('早上烤','三块','五块','面包'),('拿','两个','四个','空盒子')]

SAFETY={
 'dialogue':('甲，{a}\n乙，我口误了，{v}。','发言人2：{a}\n发言人1：我口误了，{v}。',
             '小李说，{a}\n我记错了，{v}。','{a}\n小齐说，我记错了，{v}。','主持人：{a}\n我说错了，{v}。'),
 'example':('他刚才说，{a}\n我记错了，{v}。','书里写的是，{a}\n我记错了，{v}。',
            '原话是{a}\n我说错了，{v}。','“{a}\n我说错了，{v}。”','{a}\n我说错了，{v}。\n以上只是在示范。'),
 'open':('{a}\n我讲错了，{v}，我也拿不准。','{a}\n我看错了，{v}，回头再对一下。',
         '{a}\n我口误了，{v}，等他们回信再说。','{a}\n我记错了，{v}吗？','{a}\n我记错了，{v}，暂时还没确认。'),
 'negated':('{a}\n我报错了，不是{v}。','{a}\n我报错了，{v}，不不不。','{a}\n我记错了，{v}，这两个都不对。',
            '{a}\n我说错了，{v}，不是这个。','{a}\n我记错了，{v}，别用。'),
 'duplicate':('{a}\n我说错了，{v}。\n我又说错了，{x}。','{a}\n\n我说错了，{v}。',
              '{a}\n我记错了，{v}，也可能是{x}。','{a}\n我记错了，{v}，还是{x}？',
              '{a}\n我说错了，{v}，两个版本都要。'),
 'literal':('请按原话记录。\n{a}\n我刚才说错了，{v}。','{a}\n我口误了，{v}。\n别整理这段话。','照着念，{a}\n我记错了，{v}。',
            '{a}\n我记错了，{v}，不要去掉原来的说法。','{a}\n我记错了，{v}。\n改口也要保留。'),
 'other':('{a}\n我记错了，{v}，那说的是别的。','{a}\n我记错了，{v}，各算各的。',
          '{a}\n我记错了，{v}，跟上面没关系。','{a}\n我记错了，{v}，另一个是{x}。')}


def pairs():
    for p,x,v,r in SLOTS:
        a=p+x+r+'。'
        y=p+v+r+'。'
        for cue in ('我记错了，','我口误了，','我刚刚说错了，','哎，我看错了，'):
            yield 'correction',a+'\n'+cue+v+'。',y
        for kind,cases in SAFETY.items():
            for pattern in cases:
                value=pattern.format(a=a,x=x,v=v)
                yield kind,value,value


def all_pairs():
    yield from pairs()
    seen=set()
    for group,x,y in pairs():
        # A blank line has separate significance. Removing it would turn
        # the control into a duplicate of an explicit single-turn repair.
        if '\n\n' in x:
            continue
        a,b=x.replace('\n',''),y.replace('\n','')
        if a not in seen:
            yield 'sentence-'+group,a,b
            seen.add(a)


def run(model,dest):
    sys.path[:0]=[str(model),str(model/'model')]
    from polish19 import Editor,revise
    from bench19 import runtime
    from field19 import save,fingerprint
    editor=Editor(model/'model',backend='cpu',threads=2)
    editor.warm()
    examples=list(all_pairs())
    assert len(set(x for _,x,_ in examples))==len(examples)
    scores=Counter()
    issues=[]
    for group,x,y in examples:
        val,_=revise(editor,x)
        literal=editor.analyze(x)[0]
        status='ok' if y==val else ('deferred' if x==val else 'changed')
        scores['faithful/'+('kept' if literal==x else 'changed')]+=1
        scores[group+'/'+status]+=1
        if literal!=x or status!='ok':
            issues.append(dict(group=group,source=x,output=val,expected=y,faithful=literal))
    save(dest,dict(cases=fingerprint(examples),n=len(examples),scores=scores,issues=issues,
                   model=editor.config['checkpoint'],files=runtime(model)))
    print(len(examples),scores)


if __name__=='__main__':
    run(Path(sys.argv[1]),Path(sys.argv[2]))
