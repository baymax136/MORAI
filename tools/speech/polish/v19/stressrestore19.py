"""Generated abstention and positive controls for restatement in explicit preview.

All strings are written for this development audit. Do not use the scores
to estimate incidence in ordinary speech. Negative controls include a
conflicting third argument, relatives, nested quotation and late reversals.
"""
import argparse
from collections import Counter,defaultdict
from pathlib import Path
from bench19 import start,runtime
from field19 import digest,fingerprint,save


def prompts():
    for stem,a,b,c in [('他叫','孙','朱','青松'),('她叫','李','刘','云'),('我叫','吴','伍','晓晓'),
                       ('我的名字是','赵','周','卓'),('她名叫','罗','温','慧敏'),('他叫','张','章','旭'),
                       ('他叫','高','吕','伟'),('她的名字是','潘','胡','琳')]:
        t=f'{stem}{a}{c}，我刚才把姓说错了，姓{b}，{b}{c}。'
        yield 'surname',t,f'{stem}{b}{c}。'
        for alternate in (f'姓{a}，{b}{c}',f'姓{b}，{a}{c}',f'姓{b}，{b}莹莹',f'姓{b}吗，{b}{c}',
                          f'你姓{b}，{b}{c}',f'我姓{b}，{b}{c}',f'姓{b}还是姓{a}，{b}{c}'):
            yield 'mixedName',t.replace(f'姓{b}，{b}{c}',alternate),None
    for verb,obj,unit,qual in [('准备','衬衫','件','宽松的'),('留','毛巾','条','长的'),('拿','卷尺','把','蓝色的'),
                              ('带','彩笔','盒','新的'),('找','海报','张','横版的'),('借','桌布','条','红的'),
                              ('带上','雨伞','把','大号的'),('装','饼干','袋','原味的')]:
        t=f'先{verb}三{unit}{obj}，不对，五{unit}，嗯不用改，还是原先的三{unit}，都要{qual}。'
        yield 'back',t,f'先{verb}三{unit}{obj}，都要{qual}。'
        for z in (f'四{unit}',f'五{unit}',f'三十{unit}',f'七八{unit}',f'三百{unit}','三份',f'三{unit}再加一份'):
            yield 'countConflict',t.replace('原先的三'+unit,'原先的'+z),None
    for a,b,v,r in [('外套','围巾','挂','起来'),('衬衣','裙子','叠','起来'),('木椅','沙发','搬','出去'),
                    ('行李','背包','放','下来'),('图册','卡片','印','出来'),('桌子','花瓶','摆','上去'),
                    ('被子','床单','收','起来'),('点心','晚饭','留','下来')]:
        t=f'{a}别{v}{r}，哦不对，我把话说反了，是别{v}{b}，{a}还是{v}{r}。'
        yield 'scope',t,f'别{v}{b}，{a}还是{v}{r}。'
        for m in (f'{b}还是{v}{r}',f'{a}还是别{v}{r}',f'{a}还是先等等',f'{a}不一定{v}{r}',
                  f'{a}还是不用{v}{r}',f'{a}还是要不要{v}{r}',f'{a}还是{v}{r}吗'):
            yield 'mixedScope',t.replace(f'{a}还是{v}{r}',m),None
    for a,b,v,c in [('同学','哥哥','八岁','就学了钢琴'),('邻居','孩子','六岁','那年参加了比赛'),
                    ('朋友','女儿','十岁','去过海边的小镇'),('舍友','姐姐','五岁','的时候去了外地'),
                    ('同事','妹妹','六块六','买了个漂亮的风筝'),('亲戚','父亲','八块八','买到一支钢笔'),
                    ('同学','儿子','七块五','买了三本画册'),('朋友','母亲','八块九','买了小音箱')]:
        t=f'我有一个{a}{v}，呃，不，{a}的{b}{v}{c}。'
        yield 'relative',t,f'我有一个{a}的{b}{v}{c}。'
        for u in (f'{b}九十元',f'{b}十九岁',f'{b}反对，{v}',f'{b}说过，{v}',f'{b}和我{v}',f'另一个{b}{v}'):
            yield 'mixedRelative',t.replace(b+v,u),None


def cases():
    for g,t,y in prompts():
        yield g,t,y
        if y is None:continue
        for p in ('如果他说，','举个例子，','原话是，','请逐句照念，','我只报一次，','我复述一下，','会议记录，',
                  '她刚才告诉我说，','我在转述录音，','当时对方表示，','先别处理，','还是我来念，原文如下。'):
            yield 'quoted',p+t,None
        for a in ('现在不作数了。','还是等他确认。','可是我还没拿定主意。','这段话要全部保留。','每一步都得写上。',
                  '我只是给个例子。','先别处理。','这样说对吗？','先不要执行。','我不一定这么选。','这是备选。','请照抄。',
                  '你先别照做。','我还在考虑。','还没得到批准。','两种说法都写上。','改口过程也记下来。','这是假设。'):
            yield 'later',t+a,None
    for item in ('新方案','钥匙扣','水杯','笔记本','台灯','充电器','风扇','主意'):
        for point in ('我我想一下','我想一想','我再考虑考虑','我先琢磨一下'):
            t=f'我们暂时换成这个嘛，嗯，{point}，我们就换成一个，还是换成一个{item}嘛。'
            yield 'undecided',t,None


def evaluate(home,path,require):
    e,_=start(home)
    from polish19 import revise
    counts=defaultdict(Counter)
    wrong=[]
    data=list(cases())
    for i,(g,t,y)in enumerate(data):
        z,detail=revise(e,t)
        if any(v and 'fallback'in k.lower()for k,v in detail.items()):raise RuntimeError('Fallback')
        check=counts[g]
        check.update(n=1,correct=int(z==y if y else z==t),unresolved=int(bool(y)and z==t))
        if z not in (t,y):
            check['wrong']+=1
            wrong.append(dict(group=g,input=t,wanted=y,actual=z,trace=detail))
        if (i+1)%250==0:print(i+1,len(wrong),flush=True)
    report=dict(checkpoint=e.config['checkpoint'],runtime=runtime(home),policy=digest(Path(__file__)),
                cases=fingerprint(data),groups=counts,n=len(data),wrong=len(wrong),issues=wrong)
    save(path,report)
    print(len(data),len(wrong),{g:[c['correct'],c['unresolved'],c['wrong']]for g,c in counts.items()})
    if require and wrong:raise RuntimeError('Risky change')


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('home',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--require',action='store_true')
    a=p.parse_args()
    evaluate(a.home,a.out,a.require)
