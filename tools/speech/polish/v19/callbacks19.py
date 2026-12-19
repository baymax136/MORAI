"""Editorial development set for late self-corrections. No training. No blind claims."""
import argparse
from pathlib import Path
from collections import Counter
from field19 import load,save,fingerprint,letters,digest

# Subject, named attribute, source frame with one slot, old and new value,
# intervening clause, and a competing frame of the same type.
FIELDS=[
 ('彩排','日期','彩排放在{}。','周五','周四','舞台已经搭好了。','演出放在周六。'),
 ('野餐','日期','野餐安排在{}。','八月三号','八月九号','垫子我来带。','露营安排在八月五号。'),
 ('合唱团','时间','合唱团{}集合。','下午两点','下午三点','大家都穿白衬衣。','舞蹈队下午四点集合。'),
 ('合影','时间','合影定在{}。','上午十点','上午九点','照相机已经架好了。','典礼定在上午十一点。'),
 ('讲义','数量','讲义印{}。','三份','七份','文件放桌上。','报名表印五份。'),
 ('纸杯','数量','纸杯买{}。','四包','八包','箱子留在屋里。','餐巾纸买六包。'),
 ('海报','颜色','海报用{}。','蓝色','白色','图案选好了。','贴纸用绿色。'),
 ('围巾','颜色','围巾选{}。','红色','黑色','毛衣已经织好了。','手套选紫色。'),
 ('布景','位置','布景放在{}。','东侧','西侧','幕布已经挂好了。','音响放在北侧。'),
 ('展板','位置','展板摆在{}。','左边','右边','这块是手工画的。','花箱摆在左边。'),
 ('外套','尺码','外套要{}。','大号','中号','围巾已经买好了。','衬衣要小号。'),
 ('头盔','尺码','头盔选{}。','小号','大号','先试试手套。','护膝选中号。')]

LIMITS=[
 ('去年','今年','预算','三万块钱','八万块钱','五万'),
 ('上个月','这个月','客流量','三千人','五千人','四千人'),
 ('上周','这周','产量','六百件','七百件','九百件'),
 ('上个季度','这个季度','报名人数','五十人','六十人','八十人'),
 ('上学期','这学期','平均成绩','八十分','八十五分','九十分'),
 ('上个月','这个月','用水量','四十吨','八十吨','五十吨')]


def samples():
    for j,(name,role,phrase,x,y,mid,rival) in enumerate(FIELDS):
        old,new=phrase.format(x),phrase.format(y)
        cue='刚才'+role+'我说错了，应该是'+y+'。'
        named='我刚才把'+name+'的'+role+'说错了，是'+y+'。'
        repeated=name+'的'+role+'我刚才说错了，改成'+y+'。'
        yield 'late',old+mid+cue,new+mid
        yield 'named',old+rival+named,new+rival
        yield 'break',old+'\n'+mid+'\n'+repeated,new+'\n'+mid
        yield 'detour',old+mid+named+'工具在门边。',new+mid+'工具在门边。'
        for s in (old+rival+cue,old+mid+cue+'我也没把握。',old+mid+named+'等等，先别改。',
                  '主持人说，'+old+mid+cue,'甲，'+old+'乙，'+mid+named,old+mid+named+'这是举例。',
                  '如果'+old+mid+cue,old+mid+cue+'我说的是另一件事。',
                  old+mid+cue.replace(role,FIELDS[(j+2)%len(FIELDS)][1]),
                  '照原样记下来。'+old+mid+named,
                  old+mid+named.replace(name,'别的节目'),old+mid+'我没说错，'+y+'是后面的。'):
            yield 'preserve',s,s
    for earlier,later,role,a,b,c in LIMITS:
        before=earlier+'的'+role+'，嗯，就是在'
        tail='左右。然后'+later+'是'+c+'。'
        change='左右吧。哦，不是，在'
        s=before+a+change+b+tail
        yield 'approximate',s,before+b+tail
        for t in (s+'我还不确定。',s.replace('不是，','不是说，'),s.replace('哦，不是','要是'),
                  s.replace('不是，','不是，另外一个组'),s.replace('不是，','不是，最多'),
                  s.replace('左右。','以内。'),s.replace('然后','如果'),s+'还是前一个吧。'):
            yield 'preserve',t,t


def evaluate(args):
    tests=list(samples())
    source=fingerprint(tests)
    assert len(set(x for _,x,_ in tests))==len(tests)
    if args.task=='4B':
        from baseline19 import say
        values,meta=say(args,[x for _,x,_ in tests])
        predictions=[z['text'] for z in values]
    else:
        from written19 import load_editor
        editor,revise,meta=load_editor(args)
        predictions=[];default=[]
        for _,x,_ in tests:
            y,info=revise(editor,x)
            draft,proof=editor.analyze(x)
            assert not any(v for block in (proof,info) for k,v in block.items() if 'fallback' in k.lower())
            predictions.append(y)
            default.append(draft)
        meta['ordinaryChanged']=sum(x!=z for (_,x,_),z in zip(tests,default))
    report={}
    for (group,x,y),p in zip(tests,predictions,strict=True):
        counter=report.setdefault(group,Counter())
        counter['n']+=1
        counter['verbatim']+=int(p==y)
        counter['characters']+=int(letters(p)==letters(y))
        counter['held']+=int(x!=y and letters(p)==letters(x))
    print(args.task,len(tests),dict(report),flush=True)
    save(args.output,dict(source=source,meta=meta,report=report,values=predictions,
                          result=fingerprint(predictions),method=digest(Path(__file__))))


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit','model','output'):
        cli.add_argument(key,type=Path)
    cli.add_argument('task',choices=('1.9','1.8','4B'))
    assert __debug__
    evaluate(cli.parse_args())

