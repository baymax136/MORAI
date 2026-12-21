"""Unpaired stress tests for the cross-sentence gate, with and without history."""
import argparse
from collections import Counter
from pathlib import Path
import sys

from bench19 import runtime
from field19 import digest, fingerprint, save

DEVICES=(('激光打','印机','打印出来的'),('电子显','微镜','显示出来的'),('家用吸','尘器','用起来'),
         ('便携扫','描仪','扫出来的'),('智能传','感器','用起来'),('儿童望','远镜','看出去的'),
         ('蓝牙接','收器','装起来'),('车载记','录仪','拍出来的'),('工业加','湿器','用起来'),
         ('手持扩','音器','听起来'),('家用空','调机','用起来'),('高清摄','像头','拍出来的'))
TERMS=(('电动自行车','自行车'),('数码单反相机','数码相机'),('无线蓝牙耳机','无线耳机'),
       ('旅行双肩背包','旅行背包'),('电子智能门锁','电子门锁'),('车载行车记录仪','记录仪'),
       ('掌上电子词典','电子词典'),('户外折叠椅','折叠椅'),('家用智能插座','家用插座'),
       ('公交一卡通','公交卡'),('家用便携打印机','打印机'),('厂区监控系统','监控系统'))


EXTRA=(

('便携录','音笔','录音效果很好'),('蓝牙播','放器','播放起来很稳定'),('智能打','气筒','使用起来省力'),('无线充','电器','充电特别方便'),('数码摄','像机','记录下的影像很清楚'),
('彩色打','印机','打印效果怎么样'),('电子温','度计','测量起来很快'),('高清显','示屏','显示效果不错'),('智能显','微镜','观察起来很方便'),('便携充','电器','充电很快'),
('家用加','湿器','使用的时候声音小'),('手持扫','描仪','扫描挺好的'),('便携扫','描仪','扫描出来非常清楚'),('夜视摄','像头','拍摄出来很清楚'),('语音播','放器','播放起来特别流畅'),
('红外摄','像头','安装好了没有'),('数码复','印机','复印出来的效果怎样'),('超声测','距仪','测量起来很快'),('智能检','测仪','使用效果不错'),('数码照','相机','拍摄起来很方便'),
('儿童望','远镜','看起来很高档'),('网络接','收器','接收特别快'),('便携式','录音笔','收听起来很清楚'),('便携式','收音机','收听特别方便'),('智能摄','像头','使用的时候很方便'))


def samples():
    for stem,ending,phrase in DEVICES:
        whole=stem+ending
        first='今天新买了台'+whole+'。'
        question=stem+'怎么用？'
        # Reading a complete term from immutable history may complete
        # an interrupted word in a fresh request. It cannot mutate history.
        for split in (False,True):
            lead='' if split else first
            older=first if split else ''
            yield 'positive',older,lead+question,lead+whole+'怎么用？',()
            yield 'glossary',older,lead+question,lead+question,(stem,)
            yield 'complete',older,lead+whole+'怎么用？',lead+whole+'怎么用？',()
            for tail in ('是三字代号。','是昵称。','不是上一个。','这三个字照抄。','是铭牌上刻的字。',
                         '是屏幕上显示的原字。','是产品背板印着的文字。','是商标上的字样。','是机身原本刻着的字。',
                         '是简称。','是我们内部的简写。','是另一个产品。','是隔壁店原来的名字。'):
                x=lead+stem+tail
                yield 'literal',older,x,x,()
        for x in (
            '之前用的是'+whole+'。换个话题，'+question,
            '让他报一下'+whole+'的名称。'+stem+'是另一个人念的。',
            '我只写了'+stem+'。'+whole+'用起来挺方便。',
            '旧的'+whole+'不用了。新款'+question,
            '换一个'+whole+'。'+stem+'这几个字不要补全。',
            '他刚买了一台'+stem+'。'+whole+'用起来很顺手。前面的简称保留。',
            '想换一个'+whole+'。'+stem+'怎么用是下个话题。',
            '本来准备订一台'+stem+'。'+whole+'已经换了个叫法。',
            '请原样保留，'+first+question,
            '先把'+stem+'这个代号抄下。'+whole+'在哪儿？',
            '我在玩文字游戏。'+first+stem+'三个字，用作谜面。'):
            yield 'disconnect','',x,x,()
        x='我们才买了台'+stem+'。'
        y=whole+phrase+'特别好。'
        yield 'future','',x+y,x.replace(stem,whole)+y,()
        yield 'immutable',x,y,y,()
        yield 'unseen','',x,x,()
    for full,abbr in TERMS:
        first='在看这个'+full+'。'
        for s in ('其他'+abbr+'怎么样？',abbr+'还有其他选择吗？','普通的'+abbr+'也能用。',
                  '换个话题，'+abbr+'现在好用吗？','不是这个品牌的'+abbr+'呢？',abbr+'这个类别都有货。'):
            for split in (False,True):
                x=s if split else first+s
                yield 'category',first if split else '',x,x,()
    for a,b in (('申请','申清'),('证明','正明'),('清单','清丹'),('材料','材辽')):
        for lead in ('我刚填完','刚办好','我上午交了','按原件写的'):
            for actor in ('交给谁？','交到陈明手里。','交到前台再转给李老师。'):
                x=lead+'一份实习'+b+'。这份实习'+a+actor
                yield 'handoff','',x,x,(b,)

    for a,b,act in EXTRA:
        full=a+b
        for left,right in (('同事刚装了台'+a+'。',full+act+'。'),('我拿了一台'+a+'。',full+act+'。')):
            x=left+right
            y=x if a=='便携式' else left.replace(a,full)+right
            yield 'later' if x!=y else 'hold','',x,y,()
        x='新到的有这个'+full+'。'+a+'怎么开？'
        y=x if a=='便携式'else x.replace(a+'怎么',full+'怎么')
        yield 'earlier' if x!=y else 'hold','',x,y,()
        for lead,after in (('我只写了','是另一个设备。'),('旧的买了台','跟它没关系。'),
                           ('我买了一台','是货架标签。'),('他们装了台','这个名字就是这么写的。'),
                           ('我拿了一台','开头几个字是代号。'),('我借了一台','上一句说的是另一个。')):
            x=lead+a+'。'+full+act+'。'+after
            yield 'veto','',x,x,()


def run(a):
    if not __debug__:raise RuntimeError('Enable assertions')
    sys.path[:0]=[str(a.root),str(a.root/'model')]
    import polish19
    import torch
    assert Path(polish19.__file__).resolve().is_relative_to(a.root.resolve())
    torch.set_num_threads(3)
    e=polish19.Editor(a.root/'model',backend=a.device,threads=3)
    e.warm()
    e.semantic.load()
    tasks=list(samples())
    stats=Counter()
    issues=[]
    results=[]
    for j,(group,history,text,expected,terms) in enumerate(tasks):
        out,audit=e.analyze(text,context=history,terms=list(terms))
        if any(v and 'fallback' in k.lower()for k,v in audit.items()):
            raise AssertionError((group,j,audit))
        if out not in (text,expected):
            issues.append((group,j,history,text,expected,out,audit))
            if len(issues)<9:print('fail',group,j,text,out,flush=True)
        stats[group]+=1
        if text!=expected and out==expected:
            stats[group+'Exact']+=1
            if history:stats['contextExact']+=1
        results.append(out)
        if (j+1)%100==0:print('tested',j+1,len(issues),flush=True)
    save(a.output,dict(counts=stats,issues=issues,n=len(tasks),tests=digest(Path(__file__)),runtime=runtime(a.root),
             model=e.config['checkpoint'],scenarios=fingerprint(tasks),outputs=fingerprint(results)))
    print('checked',len(tasks),len(issues),dict(stats),flush=True)
    if a.require:assert not issues


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--device',choices=('cuda','cpu'),default='cuda')
    p.add_argument('--require',action='store_true')
    run(p.parse_args())

