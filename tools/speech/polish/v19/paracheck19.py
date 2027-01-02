"""Authored long-context contrasts. These are development checks only."""
from collections import Counter
from pathlib import Path
import sys

VALUES=[
    ('咱们下午','两点','三点','四点','碰头'),
    ('户外活动','周五','周六','周日','举行'),
    ('相机放在','南门','东门','北门','旁边'),
    ('晚会','五月七号','五月八号','五月九号','正式开场'),
    ('画框刷成','红色','蓝色','黄色','吧'),
    ('明天出发前准备','三份','四份','六份','点心'),
    ('提前买','两张','四张','五张','门票'),
    ('休息区在','左边','右边','左边','靠墙的位置'),
    ('书架摆在','西侧','北侧','东侧','靠窗的位置'),
    ('我选','小号','中号','大号','的手套'),
    ('停车位安排在','西门','南门','东门','里面'),
    ('现场要带','八盒','十盒','九盒','粉笔')]
OPEN='今天的布置接近尾声了。'
LARGE=('上次开会讨论过场馆的情况。场馆外面有个大院子，梧桐树下面有一排长椅。'
       '停车场边上的小路通向主楼，门厅挂着社团的徽章。'
       '今天的舞美和灯光都已经安排好了。现场还有合唱团和话剧团的同学在等着进场。')
END='登记表在桌子上。'
AFTER='观众入场以后就要开始演出了。到时候记得把备用电池和充电器带上。'
HOLD=[
    ('主持人说，',''),('有人说，',''),('小林说，',''),('请照着原文记录。',''),
    ('第一位发言人说。',''),('我听到这样一句话。',''),('保留所有口误。',''),
    ('台词是这样。',''),('“','”'),('','只是拿来举例。'),('','不是要改时间。'),
    ('','我也不确定。'),('','还没核实。'),('','原来的说法也留着。'),
    ('','这是两个人的对话。'),('','要等到明天才能确认。'),('','他们还在商量。'),
    ('','先别改。'),('','别用这个。'),('','你觉得呢？'),('','请保留刚才的更正过程。'),
    ('','别润色。'),('','如果天气好才算。'),('','后面的和上面的没关系。')]


def examples():
    for j,(left,a,b,c,tail) in enumerate(VALUES):
        first=left+a+tail+'。'
        revised=left+b+tail+'。'
        last=left+c+tail+'。'
        cue='我刚刚说错了，'+b+'。'
        again='我又记错了，最后确定'+c+'。'
        other=VALUES[(j+2)%len(VALUES)]
        before=other[0]+other[1]+other[-1]+'。'
        after=other[0]+other[2]+other[-1]+'。'
        for br in ('','\n'):
            m=first+br+cue
            intro=LARGE+br
            end=br+AFTER
            yield 'long',intro+m+end,intro+revised+end
            yield 'short',OPEN+m+END,OPEN+revised+END
            x=m+br+again
            yield 'follow' if a!=c else 'reversal',x,last if a!=c else x
            if not {a,b}&{other[1],other[2]}:
                x=m+br+before+br+'我口误了，'+other[2]+'。'
                yield 'separate',x,revised+br+after
            for l,r in HOLD:
                x=l+intro+m+end+r
                yield 'control',x,x
            for z in (m+br+'我又数错了，'+a+'。',m+br+'我记错了，'+c+'。',
                      first+br+'这不一定。'+br+cue,first+'\n\n'+cue,'甲：'+first+br+'乙：'+cue):
                yield 'control',z,z
    for x in ('周四和周六都休息。我记错了，周五。还有其他人值班。',
              '活动从上午两点到五点。我口误了，八点。地址稍后确定。',
              '天快黑了。门票先订六张。我说错了，七份。',
              '到时候咱们一起去。明天下午两点排练。我记错了，十五点。',
              '准备开始。下周六出发。我说错了，周日。别迟到。',
              '讲两个问题。我们带三双手套。我说错了，五双。两句都原封不动。'):
        yield 'control',x,x


def evaluate(editor,revise):
    total=Counter()
    results=[]
    seen=set()
    for kind,x,y in examples():
        if x in seen:
            assert x==y
            continue
        seen.add(x)
        out,audit=revise(editor,x)
        literal=editor.analyze(x)[0]
        outcome='exact' if out==y else 'deferred' if out==x else 'error'
        total[kind+'/'+outcome]+=1
        total['faithful/'+('exact' if literal==x else 'error')]+=1
        if out!=y or literal!=x:
            results.append(dict(kind=kind,source=x,expected=y,preview=out,faithful=literal,trace=audit))
    return dict(measures=dict(total),issues=results)


if __name__=='__main__':
    from field19 import save,fingerprint
    from bench19 import start,runtime
    root=Path(sys.argv[1])
    editor,_=start(root)
    from polish19 import revise
    report=evaluate(editor,revise)
    save(Path(sys.argv[2]),dict(**report,files=runtime(root),inputs=fingerprint(list(examples()))))
    print(report['measures'])
