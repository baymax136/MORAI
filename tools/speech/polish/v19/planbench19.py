"""Development probes for interleaved revisions and preservation of reasons.

Each positive has related non-decisions. Both character identity and a
less strict content check are reported. An intact control is scored
against the original, including the earlier and later mentions.
"""
from pathlib import Path
import argparse,re
from collections import Counter
from field19 import load,save,fingerprint,digest,letters

DELAY=[
# Topic, original time, action, explanation in the speaker's own words,
# final time and independent detail that must not be dropped.
 ('照片','月底','洗','怕褪色','明天','底片放柜子里'),
 ('新海报','周五','贴','怕排不上','周三','背景用浅色'),
 ('样书','下周','寄','怕碰上假期','本周','封面别折了'),
 ('展架','下月','拆','怕影响通行','今天','螺丝都留好'),
 ('布景','周六','搬','怕遇上下雨','周四','边角垫好'),
 ('队服','明天','领','怕来不及','今晚','小号的单放'),
 ('教室','后天','打扫','怕门打不开','今天','窗户也擦擦'),
 ('传单','周三','印','怕排队太久','周二','纸张用厚的'),
 ('墙面','明早','刷','怕赶不上','今晚','颜色不变'),
 ('场地','下周','看','怕到时候没人','这周','拍点照片回来'),
 ('桌椅','明天','摆','怕大家走不开','今天','中间留条道'),
 ('新窗帘','下个月','挂','怕耽误入住','本月','长度别改')]
PLAN=[
 ('咱们','坐地铁','那边还没开通','坐公交','下雨就打车'),
 ('我','走东门','外面人太多','走北门','沿着河走'),
 ('我们','骑单车','路面太滑','坐电车','车站就在前面'),
 ('咱俩','走小路','那边有积水','走大路','绕行也没事'),
 ('我','喝冰水','嗓子不舒服','喝温水','杯子用大的'),
 ('咱们','去江边','风太大','去公园','傍晚再回家'),
 ('我们','从桥上走','那边在施工','走地下通道','出口见'),
 ('我','用毛笔','墨汁用完了','用铅笔','纸用背面'),
 ('咱们','在阳台吃','外面太冷','在客厅吃','菜都摆好了'),
 ('我们','穿正装','天气太热','穿短袖','鞋子照旧'),
 ('我','选红色','颜色太深','选米色','搭配原来的裙子'),
 ('咱们','去游泳','泳池没开','去散步','顺路买早餐')]
PAIR=[
 ('纸杯','拿','个','餐盘','取','个'),('桌布','裁','块','椅套','做','件'),
 ('讲义','印','本','海报','贴','张'),('展板','做','块','灯架','放','个'),
 ('雨伞','借','把','雨衣','带','件'),('毛巾','取','条','脸盆','拿','个'),
 ('画框','要','个','相册','订','本'),('彩旗','插','面','标语','挂','条'),
 ('矿泉水','带','瓶','饼干','拿','包'),('座椅','搬','把','桌子','摆','张'),
 ('地图','印','张','指南','做','册'),('白板','挂','块','投影仪','借','台')]


def cases():
    out=[]
    def add(kind,x,y,retain,old):
        assert all(z in letters(y)for z in retain)
        assert all(z not in letters(y)for z in old)
        out.append(dict(group=kind,x=x,y=y,keep=retain,old=old))
    def preserve(*cases):
        for s in cases:
            out.append(dict(group='control',x=s,y=s,keep=[],old=[]))
    breaks=('，算了','。哎，算了，','，嗯算了，','。算了，')
    for i,(topic,a,v,why,b,after) in enumerate(DELAY):
        initial=topic+a+'再'+v
        tail='，'+after+'。'
        final=b+'就'+v
        x=initial+breaks[i%4]+why+'，'+final+tail
        y=why+'，'+topic+final+tail
        add('delay',x,y,[topic,why,final,after],[a])
        preserve('这是示范，'+x,x+'时间还没定。',x+'还是按原来的时间。',
                 x.replace(final,'也许'+final),x.replace(final,'另一批'+final),
                 x.replace(final,final+'行不行？'),x.replace('算了','我没说算了'))
    for i,(who,a,why,b,rest) in enumerate(PLAN):
        initial=who+a+'吧'
        tail='，'+rest+'。'
        x=initial+breaks[(i+1)%4]+why+'，'+b+'吧'+tail
        y=why+'，'+who+b+'吧'+tail
        add('plan',x,y,[who,why,b,rest],[a])
        preserve('我听他说，'+x,x+'等大家表态。',x+'前一个更好。',
                 x.replace(b+'吧','你'+b+'吧'),x.replace(b+'吧',b+'吗？'),
                 x.replace(b+'吧','不一定'+b+'吧'),x+'我刚才只是举例。')
    for i,(t,v,m,u,w,n) in enumerate(PAIR):
        first=t+v+'四'+m
        second=u+w+'三'+n
        ca=t+v+'七'+m
        cb=u+w+'两'+n
        marker=('哦，我说错了，','等等，我刚才说错了，','哎不对，','呃，刚才我报错了，')[i%4]
        base=first+'，'+second+'。'
        keep=[ca,cb]
        old=['四'+m,'三'+n]
        x=base+marker+ca+'，'+cb+'。'
        add('two',x,ca+'，'+cb+'。',keep,old)
        flip=base+marker+cb+'，'+ca+'。'
        add('reversed',flip,ca+'，'+cb+'。',keep,old)
        separated=first+'，不对，'+v+'七'+m+'，'+second+'。哦，'+u+'我说错了，'+w+'两'+n+'。'
        add('split',separated,ca+'，'+cb+'。',keep,old)
        preserve('甲说，'+x,x+'我没说要改。',x+'照头一个方案。',
                 x.replace(cb,'另外一批'+cb),x.replace(cb,'大概'+cb),x.replace(cb,ca),
                 flip+'两个都要。',flip+'先别改。',separated+'还是第一种。',
                 separated+'先核实一下。','逐字照录。'+separated,base+'另一组是'+ca+'，'+cb+'。')
    assert len(set(z['x']for z in out))==len(out)
    return out


def metrics(rows,outputs):
    ans={}
    for z,v in zip(rows,outputs,strict=True):
        a,b,y=map(letters,(z['x'],z['y'],v))
        old=any(s in y for s in z['old'])
        ready=all(s in y for s in z['keep']) and not old and (a!=b or y==a)
        correct=ready or b==y
        for group in {z['group'],'corrected'if a!=b else 'control'}:
            ans.setdefault(group,Counter()).update(n=1,chars=int(b==y),strict=int(z['y']==v),
                content=int(correct),same=int(a==y),changedNeedsReview=int(a!=y and not correct))
    return ans


def run(a):
    rows=cases()
    if a.task=='4B':
        from baseline19 import say
        items,meta=say(a,[v['x'] for v in rows])
        values=[z['text']for z in items]
    else:
        from written19 import load_editor
        e,revise,meta=load_editor(a)
        values=[]
        ordinary=[]
        for row in rows:
            s=row['x']
            result,stats=revise(e,s)
            plain,note=e.analyze(s)
            assert not any(v for q in (stats,note)for k,v in q.items()if 'fallback'in k.lower())
            ordinary.append(plain);values.append(result)
            if len(values)%80==0:
                print(a.task,len(values),flush=True)
        meta['ordinary']=fingerprint(ordinary)
        meta['ordinaryChanged']=sum(letters(z['x'])!=letters(y)for z,y in zip(rows,ordinary,strict=True))
    proof=dict(source=fingerprint(rows),evaluator=digest(Path(__file__)),meta=meta,values=values,
               scores=metrics(rows,values),outputs=fingerprint(values))
    if a.output.exists():
        assert load(a.output)==proof
    else:
        save(a.output,proof)
    print(a.task,proof['scores'],flush=True)


if __name__=='__main__':
    assert __debug__
    p=argparse.ArgumentParser()
    for key in ('work','parent','root','sayit','model','output'):
        p.add_argument(key,type=Path)
    p.add_argument('task',choices=('1.8','1.9','4B'))
    run(p.parse_args())
