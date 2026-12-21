"""Tests of opt-in oral repairs. No training material or recorded speech here."""
import argparse
from pathlib import Path
from collections import Counter,defaultdict
from field19 import save,digest,fingerprint
from bench19 import start,runtime

def positives():
    for name in ('咱们公司','我们团队','我们组','我们班','咱们学校','本部门','咱们协会','咱们工作室','咱公司','我们部门'):
        for n,z in (('一百','一百零七'),('二十','二十四'),('三十','三十八'),('一百','一百三十八'),('四十','四十九')):
            for word in ('这儿','这里','一共'):
                x=f'{name}不是{n}多人吗？{word}{n}，准确的是，{z}人。'
                yield 'precise',x,f'{name}{z}人。'
    for name in ('部门','小组','班级','会场','项目','车间','摊位','节目','环节','展台','课程','模块'):
        for rough,count in [('三四','四'),('两三','三'),('四五','五'),('五六','六')]:
            for lead in ('我们本身','我们现在','咱们这边'):
                x=f'那{rough}个{name}，{lead}{rough}个{count}个{name}，那就每一个{name}拍一个，剩下的再分。'
                yield 'interval',x,f'{lead}{count}个{name}，那就每一个{name}拍一个，剩下的再分。'
    for a,b in [('封面','宣传页'),('海报','横幅'),('服装','外套'),('内页','封底'),('展板','招牌'),('背包','挎包'),
                ('运动员','志愿者'),('主持人','参赛选手'),('宣传','接待'),('记者','摄影'),('平面设计','模特')]:
        for one,both in [('男','男女'),('女','男女'),('红','红蓝'),('黑','黑白'),('大','大小')]:
            for prefix in ('','嗯，那边的只要大的桌子，','舞台下面要留两个空位，'):
                x=prefix+f'{a}要{one}的，哎不对，就{b}，{both}都要。'
                yield 'inclusive',x,prefix+f'{b}，{both}都要。'


def controls():
    for name in ('咱公司','我们部门','我们班','咱们工作室','咱们学校'):
        for head,core,final in [('一百多人','一百','二百三十一人'),('三十多人','三十','十四人'),('二十多人','二十','二十人'),
                                ('一百多人','一百','一百二十个部门'),('一百多人','一百','一百七十户'),('一百多个','一百','一百四十人'),
                                ('一百多人','去年一百','一百三十八人'),('一百多人','他家一百','一百二十五人'),('一百多人','大概一百','七十人')]:
            x=f'{name}不是{head}吗？{core}，准确的是，{final}。'
            yield 'disagreement',x,x
    for noun in ('部门','项目','教室','课程','环节','模块','小组','摊位','节目','车间','学校','座位'):
        for n in '一两三五六七八九':
            x=f'那三四个{noun}，我们本身三四个{n}个{noun}，那就每一个{noun}拍一个，剩下的再分。'
            yield 'other_count',x,x
    for a,b in [('杯垫','窗帘'),('海报','内页'),('鞋子','外套')]:
        for c,d in [('黑','男女'),('小','红蓝'),('新','左右')]:
            x=f'{a}要{c}的，哎不对，就{b}，{d}都要。'
            yield 'other_category',x,x
    for j,(_,x,_)in enumerate(positives()):
        if j%6:continue
        for beginning in ('我正在朗读。','请别修改。','这是原话。','大姐说，','她说，','注意听例句。','我要逐字抄下来。','这是一段引用。','我模仿一下他的语气。'):
            yield 'verbatim',beginning+x,beginning+x
        for suffix in ('这句话不要改。','两个版本都要保留。','其实我还拿不准。','最后还是要听他的。','等大家确认再写。','这两种说法都可以。','我没决定。','这只是个例子。'):
            yield 'tentative',x+suffix,x+suffix

def main(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.16)
    e,_=start(a.model)
    from polish19 import revise
    cases=list(positives())+list(controls())
    assert len(set(z for _,z,_ in cases))==len(cases)
    counts=defaultdict(Counter)
    bad=[];seen=[]
    for j,(kind,x,y) in enumerate(cases):
        v,meta=revise(e,x)
        assert not any(val and 'fallback'in k.lower()for k,val in meta.items())
        err=v!=y and v!=x
        counts[kind].update(n=1,exact=int(v==y),held=int(v==x),bad=int(err),proof=int(bool(meta.get('checkedEstimate'))))
        if err:bad.append([j,kind,x,v,meta])
        seen.append(v)
        if j%400==399:print(j+1,len(bad),flush=True)
    save(a.out,dict(tests=fingerprint(cases),outputs=fingerprint(seen),metrics=dict(counts),errors=bad,
                    runtime=runtime(a.model),script=digest(Path(__file__)),checkpoint=e.config['checkpoint']))
    print(dict(counts),len(bad),flush=True)
    if a.require:assert not bad and min(counts[k]['proof'] for k in ('interval','precise','inclusive'))>0

if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    q=argparse.ArgumentParser()
    q.add_argument('model',type=Path)
    q.add_argument('out',type=Path)
    q.add_argument('--require',action='store_true')
    main(q.parse_args())
