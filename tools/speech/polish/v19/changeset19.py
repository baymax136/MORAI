"""Author-generated stress test for the scope of oral corrections.

All examples are development data. Do not count them as independent field
recordings. The conditional clauses are intentional minimal pairs.
"""
import sys
from pathlib import Path
from collections import Counter

REFERENTS=(
 ('码头约在','周二','周六','见面','周日'),('展板放在','南侧','东侧','通道','西侧'),
 ('攀岩预约','八点','九点','入场','十点'),('请借','三本','五本','画册','七本'),
 ('我们约在','下午','上午','喝茶','中午'),('请给我留','小号','中号','围裙','大号'),
 ('展会只订','四张','六张','门票','七张'),('我带同学走','西门','东门','回来','南门'),
 ('明早拿','两桶','三桶','清水','五桶'),('申请表放','三楼','四楼','前台','五楼'),
 ('我打算','明天','后天','去赶集','今天'),('咱们坐','第六排','第七排','靠左边','第八排'))
ENDING='，车我来找。'
TEMPLATES={
    'negation':('，不是{v}。','，哎，不是{v}，千万别弄反。','，不改成{v}。','，不是让你改成{v}。','，别换成{v}，我不喜欢。'),
    'withdrawal':('，不对，{v}，这句也撤回。','，我念错了，{v}，等等，这个也不对。','，不对，{v}，我又记错了。',
                  '，改成{v}，算了，当我没说。','，不，{v}，我乱猜的。','，不对，{v}，这个也别用。'),
    'different':('，不对，{v}是另一组的。','。等下，{v}是我哥的。',
                 '，不对，{v}说的是另一件事。','，改成{v}的是隔壁班。','，改成{v}以后方便多了。'),
    'open':('，不对，{v}，还差一个人点头。','，不，{v}，我随口说说。','。等等，{v}还是{w}，我得再问问。',
            '，不，{v}，我俩都没把握。','，改成{v}行吗？','，我刚说错了，{v}，也许吧。'),
    'report':('，她不同意，说改成{v}。','，小刘说不对，{v}。','，他坚持要换成{v}，我还在想。','，不对，{v}，这句台词按原文记。'),
    'literal':('，不对，{v}。我是在念他的留言。','，不对，{v}，别省掉我说错的部分。',
               '，哎，{v}。练习完这段停顿再换下一段。','，我记错了，{v}。这是录音示例。'),
    'uncertain':('，不对，{v}，或者{w}。','，不对，{v}，这也只是建议。','，我说错了，{v}，之前的也都要。',
                 '，我说错了，{v}。条件不变的话还是{x}。','，不对，{v}。其实我也不清楚。'),
}


def cases():
    for p,x,v,object_,w in REFERENTS:
        origin=p+x+object_
        target=p+v+object_+ENDING
        for note in ('，哎不对，','。我说错了，','，呃，应该是','，哦，我记混了，是'):
            yield 'ordinary',origin+note+v+ENDING,target
        for follow in ('，不对，'+w+'，等一下，最后是'+v,
                       '，啊不，'+w+'，等会，最后还是'+v):
            yield 'chain',origin+follow+ENDING,target
        for label,variants in TEMPLATES.items():
            for pat in variants:
                t=origin+pat.format(x=x,v=v,w=w)
                yield label,t,t
    for time,other in (('上午','下午'),('后天','明天'),('周五','周三'),('星期一','星期二')):
        for place,verb,argument in (('河边','接','同学'),('山下','接','徒步队'),('楼上','拿','手套'),
                                    ('街口','买','包子'),('窗口','领','票根'),('办公室','找','档案')):
            opener='我们'+time+'去'+place+verb+argument
            target='我们'+other+'去'+place+verb+argument
            for tag in ('，哦不，','，我刚才说错了，','。哎不对，'):
                yield 'argument',opener+tag+other+'去'+verb+ENDING,target+ENDING
            for tail in ('是不是','也别去了','，那是上个星期的安排','，这个时间还要问过老师',
                         '，我举个例子','，我也搞不清楚','，这条当作废','，你先不要定'):
                val=opener+'，不对，'+other+'去'+verb+tail+'。'
                yield 'argumentConflict',val,val


def run(root,dest):
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor,revise
    from bench19 import runtime
    from field19 import fingerprint,save,letters
    e=Editor(root/'model',threads=3,backend='cpu')
    e.warm()
    rows=list(cases())
    assert len(set(x for _,x,_ in rows))==len(rows)
    stats=Counter()
    errors=[]
    for j,(label,x,y) in enumerate(rows):
        z,proof=revise(e,x)
        plain,other=e.analyze(x)
        status='ok' if letters(z)==letters(y) else 'deferred' if z==x else 'wrong'
        faithful='normal' if letters(x)==letters(plain) else 'changed'
        stats[label+'/'+status]+=1
        stats[faithful]+=1
        if status!='ok' or faithful!='normal':
            errors.append(dict(id=j,group=label,source=x,expected=y,output=z,trace=proof,faithful=plain))
        if j%150==0:
            print(j,len(rows),flush=True)
    save(dest,dict(n=len(rows),stats=stats,issues=errors,model=e.config['checkpoint'],
                   runtime=runtime(root),source=fingerprint(rows)))
    print(dict(stats),flush=True)


if __name__=='__main__':
    assert __debug__
    run(Path(sys.argv[1]),Path(sys.argv[2]))
