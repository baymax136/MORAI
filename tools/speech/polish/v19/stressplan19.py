"""Complex edit-plan stress set. Independent prompts, annotated as opt-in edits.

Adversarial variants include retained history, withdrawn intent, competing
people, and near-minimal pairs where a quantity or referent no longer agrees.
Generated rows share patterns; the row count is not a population estimate.
"""
from pathlib import Path
from collections import Counter,defaultdict
import argparse
from field19 import save,fingerprint,digest,letters


def items():
    for topic,old,new in [('本周','版画','速写'),('今天','声乐','陶艺'),('这次','美术','体育'),
                          ('本节','导数','函数'),('这期','诗歌','散文'),('本集','足球','篮球')]:
        a=f'{topic}先讲{old}，那个，啊，刚收到消息，改讲{new}，{old}移到下次。'
        b=f'刚收到消息，{topic}改讲{new}，{old}移到下次。'
        yield 'schedule',a,b
    for a,b in [('公园','图书馆'),('学校','博物馆'),('海边','山里'),('展厅','茶室'),
                ('菜场','市场'),('老家','乡下')]:
        t=f'我们先去{a}再去{b}，哦不，先去{b}，算了{a}这次不去，我们只去{b}。'
        yield 'cancel',t,f'{a}这次不去，我们只去{b}。'
    for verb,obj,u,name,a,b,c,d in [('带','铅笔','支','小江','一','五','两','七'),('准备','雨伞','个','朋友','五','三','一','四'),
                                    ('拿','笔记本','本','同事','一','二','二','四'),('装','彩纸','盒','小白','三','两','一','三'),
                                    ('搬','蜡笔','箱','队长','四','三','两','五'),('留','贴纸','张','弟弟','五','四','三','七')]:
        t=f'帮我{verb}{a}{u}{obj}，哦不对，{b}{u}，{name}也要{c}{u}，总共{verb}{d}{u}。'
        yield 'sum',t,f'帮我总共{verb}{d}{u}{obj}（{name}也要{c}{u}）。'
    for x,y,z in [('橘子','菠萝','树莓'),('苹果','黄桃','椰子'),('抹茶','咖啡','柠檬'),
                  ('巧克力','薄荷','牛奶'),('酸奶','荔枝','西瓜'),('桂花','樱花','玫瑰')]:
        t=f'我想要{x}的，算了，{y}的吧，哦她不喜欢{y}，最后给我拿一盒{z}的。'
        yield 'taste',t,f'她不喜欢{y}，最后给我拿一盒{z}的。'
    for kind,head in [('省市级','先进集体'),('行业级','优秀作品'),('自治区级','科技成果'),
                      ('市区级','音乐节'),('区域级','设计比赛'),('地方级','公益活动')]:
        x=f'咱们{kind}的那个{head}啊，不是{kind}的，其实还不错。'
        yield 'modifier',x,f'咱们那个{head}啊，不是{kind}的，其实还不错。'
    for a,b in [('展览','市集'),('聚餐','晚会'),('郊游','夏令营'),('海报','社团活动'),('比赛','交流会'),('伴奏','音乐会')]:
        x=f'比方说{a}，呃，不是，就是咱们是，既然是{b}啊，{b}肯定有很多同学在现场，朋友聚会之类的。'
        yield 'restart',x,f'比方说，既然是{b}啊，{b}肯定有很多同学在现场，朋友聚会之类的。'


def suite():
    for g,t,y in items():
        yield g,t,y
        for z in ('当时他说，','请把原话逐句记下来，','不是让你整理，','旁白里写着，','只念一遍，',
                  '假设换成这种情况，','演一下这段话，','两个选择都保留，','这只是道听写题，',
                  '对方的原话是，','我在复述发言，','我没有同意他说的，','这是字幕，','我就用它做示范，'):
            yield 'prefix',z+t,z+t
        for z in ('上面全都是待选的。','可别改我的话。','每一步都要记下来。','前后两个版本都要保留。',
                  '我还没作决定。','先别处理。','我刚说的都不算数。','你觉得这是最终意见吗？','请尊重原文。',
                  '讲师让我们照念。','等他确认。','不过现在我还是拿不准。','等全部同意。','暂时只是一个想法。',
                  '我刚才只是在学他说话。','两个说法分别是我和他的。','每个用词都照录。','那段是我听到的原话。'):
            x=t+z
            yield 'suffix',x,x
    for obj,u in [('毛巾','条'),('手套','双'),('蜡笔','盒'),('杂志','本'),('彩带','卷')]:
        for a in '一两三四五六七八九':
            if a=='七':continue
            t=f'给我们拿两{u}{obj}，不对，三{u}，小周还要四{u}，最后一共拿{a}{u}。'
            yield 'inconsistent',t,t
    for x,y,z in [('湖边','公园','河边'),('宿舍','食堂','超市'),('车站','商场','展馆')]:
        for who in ('她','你','他','小方','你们','大家','他们'):
            t=f'我先去{x}再去{y}，啊不，先去{z}，算了{x}今天不去，{who}只去{y}。'
            yield 'mixed',t,t


def run(args):
    from bench19 import start,runtime
    e,a=start(args.root)
    from polish19 import revise
    counts=defaultdict(Counter)
    inputs=list(suite())
    assert len({x for _,x,_ in inputs})==len(inputs)
    errors=[]
    seen=[]
    for k,(g,t,target)in enumerate(inputs):
        y,v=revise(e,t)
        if any(q for key,q in v.items() if 'fallback'in key.lower()):raise RuntimeError((k,v))
        seen.append(y)
        perfect=letters(target)==letters(y)
        # A different but lossless rendering retains BOTH the corrected
        # subtotal and the total in their original order. Report it apart
        # from the pre-specified exact target; never relax a control row.
        subtotal=False
        if g=='sum' and t!=y and not perfect:
            left,rest=t.split('，哦不对，')
            replacement,end=rest.split('，',1)
            import re
            check=re.fullmatch(r'(帮我[一-鿿]{1,2}?)[一二两三四五六七八九]('+re.escape(replacement[-1])+r')([一-鿿]+)',left)
            subtotal=bool(check and y==check[1]+replacement+check[3]+'，'+end)
        harm=not perfect and not subtotal and t!=y
        counts[g].update(n=1,correct=int(perfect),explicitSubtotal=int(subtotal),unchanged=int(t==y),wrong=int(harm))
        if harm:errors.append([k,g,t,y,v])
        if k%200==199:print('progress',k+1,len(errors),flush=True)
    report=dict(runtime=runtime(args.root),checkpoint=e.config['checkpoint'],code=digest(Path(__file__)),
                inputs=fingerprint(inputs),outputs=fingerprint(seen),groups=dict(counts),errors=errors)
    save(args.output,report)
    print(counts,flush=True)
    if args.require:assert not errors


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    p=argparse.ArgumentParser()
    p.add_argument('root',type=Path)
    p.add_argument('output',type=Path)
    p.add_argument('--require',action='store_true')
    run(p.parse_args())
