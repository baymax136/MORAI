"""Train against ASR sentence-boundary jitter without using any recorded test output.

Carry the five original raw character pointers through punctuation augmentation.
Reported speech, contrasts and unresolved choices remain whole.
"""
from pathlib import Path
import random,re,sys
from dataset19 import Samples,h,SEED
from field19 import load,digest
from spans19 import result

BREAK=re.compile('[。！？,，；;!?、 ]+')
FILL=re.compile('([啊呀哦哎呃嗯])(?=[一-鿿])')
HESITATION='呃啊嗯哦哎呀诶'
UNCERTAIN=re.compile('不是|不对|改为|改成|说错|口误|等等|应该|改口|算了')
SLOTS=['记录','校对','讲解','准备茶点','接待','拍照','演示','整理器材','跑腿','上台','送样品','写报告','选音乐','维护设备','布置场地']
ROLES=['搭档','助教','表弟','队友','同桌','同学','朋友','姑姑','舅舅','女儿','主持人','教练','小严','小夏','小傅','小潘','小顾','小周','同伴','老曹']
MATERIAL=['海报','器材','板凳','椅子','彩纸','磁铁','桌布','名牌','杯子','纸巾','签字笔','盖子','脚架','画架','数据线','保鲜袋','玩具','垫子','点心','西瓜','红豆饼','罐头','文件袋','号码牌','传单','圆珠笔','工具箱','胶卷','礼品袋','便签','鲜花','小礼品']
QUANTITY=['两','四','五','六','八','九','十','十二','十三','十四','十五','二十','二十四','二十六','三十','三十一']
REASON=['今天得提前出发','晚上人少','那里还在下雨','刚刚多了几位','又加了一组','同事今天请假了','我把次序记颠倒了','对面今天休息','这次有老师在','那边在维修','他们临时有事','今天有点堵','可能拿不动','有人不能来','另外有人自己带','楼下没人接','少算了客人','几个人说要晚点','再来了一桌客人','我们有两批人','这会儿风大']
TAIL=['我晚点去看','带上我的那份','结束后放回原处','先把清单拿给我','剩下的都照旧','其他部分不用动','时间还按之前说的','这次辛苦了','麻烦了','不要着急','其他人不变','路上注意安全','等人到了再开始','用完告诉我','样品可以先拿走']


def bounds(parts):
    s=''
    at=[]
    for z in parts:
        s+=z
        at.append(len(s))
    return s,1+int(at[1]!=at[2]),at[:-1]


def jitter(rng,source):
    x,m,at=source
    if rng.random()<.25:
        return x,m,at,'old'
    def sign():
        return rng.choice(['，','，','，','。','！','？','，','。',''])
    def jitter_part(z):
        return BREAK.sub(lambda _:sign(),z)
    if not m:
        return jitter_part(x),0,(),'negative'
    p,e,q,u,v=at
    old=x[p:e]
    change=x[e:q]
    phrase=x[q:u]
    new=x[u:v]
    link=BREAK.sub(lambda match: rng.choice(['。','。','！','，','，','，','？']),phrase)
    if rng.random()<.46:
        link=FILL.sub(lambda m:m[0]+rng.choice('。，！'),link)
    if rng.random()<.28 and link[0] in '，。？！':
        link=rng.choice(HESITATION)+link
    if re.fullmatch('[呃啊嗯哦哎呀诶，。！？ ]*不是',link):
        # A connected negation may explicitly reject the second object.
        return x[:q]+link+new+x[v:],0,(),'negation'
    if not link or not new or not old:
        return x,m,at,'old'
    return (*bounds((x[:p],old,change,link,new,jitter_part(x[v:]))),'jitter')


def challenge(rng):
    p=rng.choice
    a,b=rng.sample(SLOTS,2)
    x,y=rng.sample(ROLES,2)
    item=p(MATERIAL)
    n,m,q=rng.sample(QUANTITY,3)
    why=p(REASON)
    tail=p('。，，')+p(TAIL)+p('。！')
    cue=p(['，哦，我弄反了。','啊！我记错了，','，我讲错了，','？不对，','。说错了。','，不好意思，我说反了，',
           '。哦，不，','，刚才口误，','。呃，我刚才说反了，','啊，不对，','，不是，','，等一下我说错了，'])
    intro=p(['这次','开场时','明天下午','下周','今天','今晚','到时候','大家到齐后','上午','下个月','这回','晚点'])
    z=rng.randrange(10)
    if z==0:
        orig=x+'负责'+a+'，'+y+'负责'+b
        new=x+'负责'+b+'，'+y+'负责'+a
        return (*bounds((intro,orig,'',cue,new,tail)),'swap')
    if z==1:
        verb=p(['带','送','拿','借','准备','打包','挑','收','买','领','要'])
        unit=p(['份','套','个','袋','盒','包','箱','组'])
        begin=intro+p(['我来','帮我','麻烦你','我们','记得'])+verb
        return (*bounds((begin,n+unit,item,cue,m+unit,tail)),'amount')
    if z in (2,3):
        verb=p(['我想让','就让','麻烦','请','我来找','我们先请'])
        return (*bounds((intro+verb,x,a,cue,y,tail)),'role')
    if z in (4,5):
        verb=p(['准备','带','借','先拿','帮我买','摆上','拿来','一起拿去','选','留'])
        obj=p(MATERIAL)
        return (*bounds((intro,verb+item+cue.rstrip('，。')+'，'+verb+obj+'。等下','，'+why,
                        p(['，还是','。我看还是','，最后就','，最终决定','，那就']),verb+p(MATERIAL),tail)),'conclusion')
    if z==6:
        s=intro+p(['有两个人都','他们当时','听他们','第一次','前后两段','先是有人'])+p(['说了','念了','写了'])+x+a+cue+y+a
        return s+p(['。把两句都留下。','，这是另外一人的话。','，前后都得记录下来。','。这句话是他自己说的。']),0,(),'reported'
    if z==7:
        return intro+x+'负责'+a+'，不是'+y+'负责'+a+tail,0,(),'denied'
    if z==8:
        return intro+'先请'+x+a+'，再请'+y+a+tail,0,(),'separate'
    return intro+'拿'+n+'份'+item+cue+m+'份'+p(['也行','都行','看情况','好像也不大对','我还没想好','先别定','可能吧','这只是建议'])+tail,0,(),'undecided'


def build(work):
    rng=random.Random(SEED+717)
    samples=Samples(work/'round7','revision')
    old={'train':set(),'valid':set()}
    for stage in ('','round2','round3','round4','round5','round6'):
        path=work/stage/'text-revision'
        manifest=load(path/'manifest.json')
        assert digest(path/'registry.json')==manifest['register']
        for k,rows in load(path/'registry.json').items():
            old[k].update(rows)
    sources=[]
    for stage in ('round4','round5','round6'):
        path=work/stage/'text-revision'
        assert digest(path/'examples.json')==load(path/'manifest.json')['sha']
        sources.append(load(path/'examples.json'))
    for side,n in [('valid',7600),('train',146000)]:
        block=old['valid' if side=='train' else 'train']
        while len(samples.splits[side])<n:
            if rng.random()<.22:
                t,m,at,label=challenge(rng)
            else:
                t,m,at,label=jitter(rng,rng.choice(rng.choice(sources)[side]))
            if h(t) not in block and h(result('revision',t,m,at)) not in block:
                samples.add(side,t,m,at,label)
    samples.finish()


if __name__=='__main__':
    assert __debug__
    build(Path(sys.argv[1]))

