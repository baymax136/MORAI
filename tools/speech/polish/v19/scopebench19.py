"""Authored development contrasts for scope, shared dates and measurements.

These checks are deliberately separate from both confirmation waves.
Strict scoring is primary. The unchanged companion (other activity,
quantity, or day) must be present. No fallback to a bag of keywords.
"""
from pathlib import Path
import argparse
from collections import Counter
from field19 import load,save,fingerprint,digest,letters


TOPICS='晨读会 稿件分享会 阅读课 讨论课 课外活动 登山活动 团练 小组会 预演 彩排 试讲 志愿活动'.split()
DATES='一三五 二四六 三五日 四二一 五六一 日五三 六日二 一四三 三二五 二一四 五一六 三五二'.split()
OUTINGS=[
 ('跳舞','参加读书会','教室太挤','下午集合'),('滑冰','打桌球','路上太滑','上午出发'),
 ('钓鱼','参观博物馆','风太大了','十点碰面'),('游园','逛书城','天气预报说有雨','早上出门'),
 ('看展','爬山','门票卖完了','下午回来'),('照相','上手工课','天气预报说要下雪','中午见'),
 ('踏青','看演出','预报说要下雨','晚点出发'),('打篮球','打乒乓球','太阳太晒','一起过去'),
 ('骑车','散步','车坏了','下午见'),('逛商场','看电影','人太多了','早点出门'),
 ('唱歌','吃冰','嗓子哑了','傍晚出发'),('踢球','看书','球场人多','下午两点见')]
TASKS=[
 ('春联','窗花','贴','怕弄脏了'),('短裤','裙子','洗','怕串色'),('图册','年历','印','怕耽误'),
 ('袖口','领口','缝','怕忘记'),('百合','月季','浇','担心天热'),('葡萄','苹果','摘','怕来不及'),
 ('卧室','阳台','扫','怕忙不过来'),('餐盘','筷子','洗','怕不够用'),('座套','头靠','换','担心下雨'),
 ('门帘','相框','挂','怕没时间'),('橱柜','地板','擦','怕落灰'),('毛衣','围巾','织','担心赶不上')]
THINGS='书柜 展架 木板 黑板 桌布 门帘 画纸 花盆 展台 床单 纸盒 长凳'.split()


def cases():
    out=[]
    def add(tag,x,y,*checks):
        assert x!=y and len(set(checks))==len(checks)
        out.append(dict(group=tag,x=x,y=y))
        for v in checks:
            assert v!=x and v!=y
            out.append(dict(group='control',x=v,y=v))

    for i,(key,days) in enumerate(zip(TOPICS,DATES,strict=True)):
        a,b,c=['周'+p for p in days]
        start=key+('定在'+a if i%2==0 else '原来说'+a+'去')
        last=['确认过了，改到','我确认过了，改到','最后改到'][i%3]
        tail=['，地点不变。','，地点还在原来的地方。','。','，人数不变。'][i%4]
        x=start+'，改到'+b+('，等等，'if i%3 else'。等一下，')+b+'也不行，'+last+c+tail
        y=key+'改到'+c+tail
        add('calendar',x,y,x.replace(last,'也许改到'),x.replace(last,'可以改到'),
            x+'前面那个才有效。',x.replace(b+'也不行',a+'也不行'),x.replace(last+c,last+b),
            x.replace(last,'另一个班改到'),x.replace(last+c,last+c+'吗？'),
            x+'后面这句只是预案。','组长的原话是，'+x,x+'这只是试读。')

    for i,(a,b,why,after) in enumerate(OUTINGS):
        actor=['咱们','我们','咱俩','我'][i%4]
        when=['明天','后天','周末','周六'][i//3]
        intend=actor+when+'去'
        old=intend+a+'吧。算了，'
        last='还是去'+b
        tail='，'+after+'。'
        x=old+why+'，'+last+tail
        y=why+'，'+actor+when+last+tail
        add('outing',x,y,x.replace(last,'他们'+last),x.replace(last,'改天'+last),x+'还要问大家。',
            x.replace(why,'要是'+why),x.replace(last,last+'吗'),x+'两边都去。',x+'只是举个例子。',
            x.replace(last,'可能'+last),x.replace(last,'不'+last),'照原文念，'+x)

    for i,(a,b,v,why) in enumerate(TASKS):
        before=['下周','周五','后天'][i%3]
        after=['今天','明天','今晚'][i%3]
        change=after+('单独'if i%2 else'先')+v
        tail=b+'还是'+before+v+'。'
        x=a+before+'再'+v+'，算了'+why+'，'+change+'，'+tail
        y=why+'，'+a+change+'，'+tail
        add('parallel',x,y,x.replace(b,a),x.replace(why,'要是'+why),x.replace(change,'另一件'+change),
            x.replace(change,'可能'+change),x.replace(change,'不能'+change),x+'最后那个不作数。',
            '我在念台词，'+x,x.replace(b,'你说'+b),x.replace(tail,tail[:-1]+'吗？'),x+'还在商量。')

    for i,thing in enumerate(THINGS):
        u,v=['长宽','宽高','高宽','长高'][i%4]
        unit=['米','厘米','毫米'][i%3]
        a,b,c=['二'+unit,'五'+unit,'三'+unit]
        marker=['哦不','我说错了','不对','口误'][i%4]
        claim=v+'没说错'
        x=thing+u+a+'，'+marker+'，'+b+'，'+v+c+'，'+claim+'，'+c+'就行。'
        y=thing+u+b+'，'+v+c+'。'
        add('dimensions',x,y,x.replace(claim,u+'没说错'),x.replace(claim,v+'可能没说错'),
            x.replace(claim,v+'说错了'),x.replace(c+'就行',a+'就行'),x.replace(marker,'也许是'),
            x.replace(claim,'另一个'+claim),x+'保留过程。',x+'单位还要确认。','这是反例。'+x,
            x.replace(claim,'我不知道'+claim+'没有'))
    assert len(set(z['x']for z in out))==len(out)
    return out


def metrics(rows,outputs):
    ans={}
    for z,p in zip(rows,outputs,strict=True):
        a,b,y=map(letters,(z['x'],z['y'],p))
        for k in {z['group'],'control'if a==b else 'correction'}:
            ans.setdefault(k,Counter()).update(n=1,chars=int(b==y),same=int(a==y),strict=int(p==z['y']),
                 changedNeedsReview=int(a!=y and b!=y))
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
