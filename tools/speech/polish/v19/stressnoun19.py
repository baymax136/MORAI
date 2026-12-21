"""Long-range spelling safety. Pairs are diagnostic, not independent recordings."""
from collections import Counter
from pathlib import Path
import argparse
from field19 import fingerprint,digest,save
from bench19 import start,runtime
from stressprior19 import BREAK

# Rare surface forms can be perfectly intentional (name, joke, dialogue, verbatim dictation).
PAIRS=(
 ('榫卯结构','笋卯结构'),('向日葵','向日魁'),('雨刮器','雨瓜器'),('无人驾驶','无人驾使'),
 ('灭火器','灭火气'),('发动机','发动鸡'),('交通信号灯','交通信号登'),('热水器','热水气'),
 ('空调机','空调鸡'),('后视镜','后试镜'),('反光镜','返光镜'),('摄像头','射像头'),
 ('电风扇','电风善'),('百叶窗','百页窗'),('变速箱','变速厢'),('舞台布景','舞台布井'),
 ('图书馆','图书管'),('计算机','计算鸡'),('电脑屏幕','电脑屏木'),('显示器','显示气'),
 ('望远镜','望远境'),('实木地板','实木地版'),('充电器','充电气'),('排水管','排水馆'))
EITHER=(
 ('活动简报','活动剪报'),('蓝花布','兰花布'),('阳光城','阳光成'),('星光里','星光礼'),
 ('蒸汽机','蒸气机'),('金桂园','金桂苑'),('王家湾','王家弯'),('考勤表','考勤标'),
 ('木棉花','木棉华'),('沙家浜','沙家滨'),('小红花','小红华'),('风景区','峰景区'),
 ('小雨点','小雨典'),('文艺汇演','文艺会演'),('天然气','天然汽'),('清水湾','青水湾'),
 ('中山路','钟山路'),('墨水瓶','墨水屏'),('西江月','西江越'),('白玉兰','白玉蓝'))
SPACER=('下楼的时候发现草地上有一只小猫，蹲在树下看着来往的行人。有人去屋里拿了个小碗倒了点水，'
        '它喝完又跑到车棚那边去了。下午回去的路上我又在屋檐底下看见了它，正伸着懒腰打哈欠。好了，咱们继续。')
def samples():
    for a,b in PAIRS:
        history='这是刚才展示的'+a+'。'
        text='我再看看那个'+b+'。'
        yield 'positive',history,text,text.replace(b,a)
        yield 'positive','请再介绍一下'+a+'。',b+'在里面吗？',a+'在里面吗？'
        for i,t in enumerate([
                '接下来是逐字记录。','这句是引用。','我换个话题。','下面是谐音梗。','前后不是同一个名词。',
                '请保留我的写法。','我要录一条广告语。','接下来是人物的网名。','现在说的是商标。',
                '这次是另一个人的名字。','这一段我在念诗。','下边要注意异体字。','下面这句是对白。',
                '话说回来，不要纠错。','以我的原稿为准。','后面是个测试口令。',
                '听写开始。','注音练习开始。','前面那个作废了。','请按字面意思记录。']):
            yield 'scope',history+t,text,text
        for prefix,suffix in [('请写下','这三个字'),('我说的是','这个绰号'),('明天去','路'),('上面写了',''),('他就叫',''),
                              ('昨天说起','公司'),('楼下的','幼儿园招生了'),('在','图书馆门口等我'),
                              ('请原封不动写',''),('她这次用的笔名是',''),('门口挂着','的招牌'),("我买的是「","」系列"),
                              ('这叫“','”'),("作品叫作'","'"),('名称是',''),('第一家是',''),('我要去的','街不在地图上')]:
            t=prefix+b+suffix+'。'
            yield 'name',history,t,t
        yield 'reverse','这是刚才展示的'+b+'。',text.replace(b,a),text.replace(b,a)
        yield 'repeat',history+'旁边的'+b+'很好看。',text,text
    for a,b in EITHER:
        for h,x in [('我想给你看看{}。','我还想看看那个{}。'),('我拍了{}的照片。','附近的{}也很好看。'),
                    ('前面是{}。','可以从{}绕过去吗？'),('她喜欢{}。','我喜欢的是{}。')]:
            yield 'alternative',h.format(a),x.format(b),x.format(b)


def main(a):
    import torch
    torch.cuda.set_per_process_memory_fraction(.13)
    e,_=start(a.model)
    import nounedge19
    cases=list(samples())
    counts=Counter()
    repairs=Counter()
    issues=[]
    log=[]
    for j,(group,prompt,x,y)in enumerate(cases):
        h=prompt+([SPACER,BREAK][j%2])
        for mode,t,p,y0 in [('full',h+x,'',h+y),('prior',x,h,y)]:
            v,stats=nounedge19.review(e,t,p,(t,{}))
            counts[mode+'_'+group]+=1
            if v!=t:repairs[mode+'_'+group]+=1
            log.append((j,mode,v))
            if v!=t and v!=y0:issues.append([j,group,mode,h,x,v])
            if a.complete or group=='positive':
                out,meta=e.analyze(t,context=p)
                assert not any(z and 'fallback'in k.lower() for k,z in meta.items())
                log.append((j,mode,out))
                if group!='positive':
                    if out!=t:issues.append([j,'pipeline_'+group,mode,h,x,out])
                    continue
                if out==y0:repairs[mode+'_endToEnd']+=1
                elif out!=t:issues.append([j,'endToEnd',mode,h,x,out])
    save(a.report,dict(complete=a.complete,counts=counts,edits=repairs,issues=issues,tests=fingerprint(cases),runtime=runtime(a.model),
                       model=e.config['checkpoint'],script=digest(Path(__file__)),outputs=fingerprint(log)))
    print(counts,repairs,len(issues),flush=True)
    if a.require:assert not issues and min(repairs[k+'_endToEnd'] for k in ('prior','full'))>=3

if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    p=argparse.ArgumentParser()
    p.add_argument('model',type=Path)
    p.add_argument('report',type=Path)
    p.add_argument('--complete',action='store_true')
    p.add_argument('--require',action='store_true')
    main(p.parse_args())
