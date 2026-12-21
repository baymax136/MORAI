"""Revision previews. Independent construction tests for qualifiers and counts."""
import argparse
from collections import defaultdict,Counter
from pathlib import Path
from field19 import fingerprint,save,digest
from bench19 import start,runtime

def intended():
    for label in ('柜子高度','海报宽','坐垫长度','画框宽','地毯长','木板厚度','这个书架高','横幅宽','镜框宽','投影幕布长'):
        for a,b,unit in [('十六','一百六十','公分'),('二十','两百','厘米'),('15','150','毫米'),('十八','一百八十','公分')]:
            for scope in ('算上边框的','包括边条在内','不算底座','带上外框'):
                x=f'{label}{a}{unit}，{scope}。啊我少说了个零，是{b}{unit}，其他不变。'
                yield 'scale',x,f'{label}{b}{unit}，{scope}，其他不变。'
        yield 'scale',f'{label}一百五十厘米，带上侧边。哎我多说了一个零，是十五厘米。',f'{label}十五厘米，带上侧边。'
    for who in ('小组比赛','单人比赛','周末','节假日','预赛','试用期间','练习时','加赛','第一阶段','阅读课'):
        for basis,unit in [('一天算','分'),('每次加','分'),('每周读','页'),('一天做','份'),('每天练','分钟')]:
            for a,b in [('六','八'),('十','十二'),('二十','三十')]:
                yield 'rate',f'{who}{basis}{a}{unit}。我收回刚才那个数，最新的规则是{basis}{b}{unit}，其他不变。',f'{who}{basis}{b}{unit}，其他不变。'
    for obj in ('这块布料','画纸','木板','这张纸','这个零件','卡片','门板','织物'):
        for a,b in [('正面','背面'),('左边','右边'),('内侧','外侧'),('背面','正面')]:
            for act,word in [('喷','点水'),('洗','一下'),('擦','一遍'),('印','一下')]:
                x=f'{obj}{a}{act}{word}，哎我说反了，只能{act}{b}，{a}不能{act}，记住了。'
                yield 'side',x,f'{obj}只能{act}{b}，{a}不能{act}，记住了。'
    for obj,a,b in [('窗户','关上','留条缝'),('窗帘','拉上','留一半'),('电视','关掉','调小声'),
                    ('音箱','关掉','调低一点'),('收音机','关掉','开小点'),('台灯','关掉','调暗点'),
                    ('房门','关上','留一道缝'),('空调','关掉','调低点'),('灯光','关掉','调暗一点')]:
        for reason in ('我还在看书','外面有点吵','屋里不太亮','大家都在休息','有人在外面','孩子已经睡了'):
            x=f'{obj}{a}，哦不，{b}，{reason}。'
            yield 'level',x,f'{obj}{b}，{reason}。'
    for obj,a,b in [('这条鱼','清蒸','红烧'),('这只鸡','清炖','香煎'),('这杯咖啡','加冰','热的'),
                    ('这杯红茶','半糖','微糖'),('这碗粉','微辣','清汤'),('这件上衣','蓝色','黑色'),
                    ('那杯绿茶','多冰','少冰'),('这份饭','小份','中份')]:
        for then in ('昨天','前天','平时','往常','上回','上次'):
            x=f'{obj}和{then}一样，{a}。哦，不对，今天要{b}，剩下的照旧。'
            yield 'habit',x,f'{obj}今天要{b}，剩下的照旧。'
    for when in ('八','九','七','六'):
        for a,b in [('二','三'),('八','九'),('一','六'),('七','四')]:
            for note in ('那会儿还在念书','刚上初中的时候','我刚搬去那边','我们还在村子里住'):
                x=f'我记得是{when}几年，{when}{a}年。等会儿，应该是{when}{b}年，{note}。'
                yield 'year',x,f'我记得应该是{when}{b}年，{note}。'

def controls():
    for label in ('书桌宽','门垫长','沙发高度','底座厚度','笔记本宽','礼盒长度','鞋柜高度','画框宽','窗帘长','墙面高'):
        for a,b in [('十五','一百六十'),('十三','一百四十'),('十','九十'),('六','七十'),('50','505'),('九十','九十'),('二十','二')]:
            for phrase in ('算上装饰条的。',''):
                x=f'{label}{a}厘米，{phrase}我少说了一个零，是{b}厘米。'
                yield 'ratio',x,x
        for unit in ('毫米','米','公斤','公分','英寸','分米'):
            x=f'{label}十五厘米，算上边框。少说了个零，是一百五十{unit}。'
            yield 'unit',x,x
    for i,(_,x,y) in enumerate(intended()):
        if i%7:continue
        for lead in ('这是一段台词。','请原封不动写下来。','大家在练习朗读。','请逐字保留。','我在模仿别人。','她说，','以下是原话。','他是这么说的，'):
            yield 'reported',lead+x,lead+x
        for end in ('先别执行。','两句话都要保留。','其实还没有确定。','你觉得这样好吗？','这是别人说的原话。',
                    '刚才那两种都可以。','以上都是例子。','等大家确认再说。','我还没想好。','刚才那些不作数。'):
            yield 'tentative',x+end,x+end
    for a in ('叶子','布料','毛巾','纸板','镜片','卡片','玩具','照片','塑料板','玻璃杯'):
        for b,c in [('正面','正面'),('左边','正面'),('上面','正面'),('背面','左边'),('外侧','正面')]:
            x=f'{a}{b}喷点水，啊我弄反了，只能喷{c}，{b}不能沾水，小心点。'
            yield 'direction',x,x
    for old,new in [('红色','小份'),('加冰','微糖'),('半糖','小杯'),('热的','全糖'),('黑色','加冰')]:
        for subject in ('这杯茶','这杯果汁','这壶水','这份点心','这杯水'):
            x=f'{subject}跟平时一样，{old}。嗯，不对，今天要{new}，别的照旧。'
            yield 'axis',x,x


def main(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.16)
    e,_=start(a.root)
    from polish19 import revise
    counts=defaultdict(Counter)
    cases=list(intended())+list(controls())
    assert len(set(x for _,x,y in cases))==len(cases)
    log=[];bad=[]
    for j,(group,x,target) in enumerate(cases):
        v,trace=revise(e,x)
        assert not any(y and 'fallback' in k.lower()for k,y in trace.items())
        log.append(v)
        error=v!=target and v!=x
        counts[group].update(n=1,perfect=int(v==target),wrong=int(error),held=int(v==x),checked=int(bool(trace.get('checkedPhrase'))))
        if error:bad.append((j,group,x,v,trace))
        if j%400==399:print(j+1,len(bad),flush=True)
    save(a.output,dict(inputs=fingerprint(cases),outputs=fingerprint(log),model=e.config['checkpoint'],
                       script=digest(Path(__file__)),runtime=runtime(a.root),metrics=dict(counts),errors=bad))
    print(dict(counts),len(bad),flush=True)
    if a.require:
        assert not bad
        assert min(counts[n]['checked']for n in ('level','habit','scale','rate','year','side'))>0


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    q=argparse.ArgumentParser()
    q.add_argument('root',type=Path)
    q.add_argument('output',type=Path)
    q.add_argument('--require',action='store_true')
    main(q.parse_args())
