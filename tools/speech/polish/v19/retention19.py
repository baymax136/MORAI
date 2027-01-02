"""Extra development tests for retention of reasons, scopes, roles and units."""
from collections import Counter,defaultdict
from pathlib import Path
import re,sys
from field19 import fingerprint,save,letters


def ordinary():
    # Separate labels, changing date but preserving a cause, or replacing
    # one argument across a hesitation. No prefix is a recognition hint.
    for p,a,b,rest in [
            ('小组讨论','星期六','星期天','午饭后再来'),
            ('节目彩排','周四','周三','还是老地方'),
            ('书法比赛','周日','周二','请带一支笔'),
            ('户外活动','下周一','下周五','其他不用改')]:
        for reason in ('我没空','他有课','我正好要出差'):
            yield 'cause',f'{p}时间{a}吧。哦，{a}{reason}，改到{b}，{rest}。',(
                f'{a}{reason}。{p}时间改到{b}，{rest}。',)
        for v in ('上午','下午','晚上'):
            x=f'{p}定在{a}，啊不，{b}，集合时间是{v}四点，呃，我说晚了，三点。'
            yield 'time',x,(f'{p}定在{b}，集合时间是{v}三点。',)
    for p,a,b,t in [('前厅是','朝西','朝东','后面是花园'),('机房在','楼上','楼下','就在门口'),
                    ('厂区在','南边','北边','要走十分钟'),('我们去','昆明','贵阳','下个月再走'),
                    ('这门课是','去年','前年','课本还是旧的'),('模型有','四层','六层','外面还有一层壳')]:
        yield 'contrast',f'{p}{a}，哦，不是{a}，是{b}，{t}。',(f'{p}{b}，{t}。',)
    for a,b,c,d in [('三点','四点','九点','八点'),('十点','九点','六点','七点'),
                     ('十一点','十点','四点半','三点半'),('八点','八点半','五点','五点一刻')]:
        yield 'roles',f'入场是上午{a}。哦不，{b}。散场是下午{c}，呃，我说错了，{d}。',(
            f'入场是上午{b}。散场是下午{d}。',)
    for a,b,c in [('红色','蓝色','风衣'),('小号','中号','背包'),('原味','草莓味','面包'),('大号','小号','球衣')]:
        yield 'modifier',f'我选的是{a}的{c}，噢不，{b}的。你那个才是{a}。',(
            f'我选的是{b}的{c}。你那个才是{a}。',)


CAUTION=[
    '我读一段速记，{}。','我转述一下现场的说法，{}。','{}。这两句一个字都别丢。',
    '他讲的是{}。','群公告上写的是{}。','{}。我是在重复刚才听到的内容。',
    '记住两种说法，{}。','{}。先别动，还要核实。','假设有人说{}，你会怎么处理？',
    '先把有争议的两个都列出来，{}。','{}。不过还得对一下，哪天合适还没定。',
    '要是我说{}，你别当真。','{}。请保留我改口的过程。','{}。我只是举个例子。',
    '甲说{}，乙摇头。','这段录音说的是{}。','{}。我记不太准，回头再确认。',
    '这是两个人在说话，{}。','他发来了一段语音，{}。','{}。现在只是提议，等其他人表态。'
]


def examples():
    for name,x,p in ordinary():
        yield name,x,p
        for k,form in enumerate(CAUTION):
            y=form.format(x.rstrip('。'))
            yield 'control'+str(k),y,(y,)
    for a,b in [('周一','周三'),('昨天','今天'),('下周二','下周五'),('前天','上周六')]:
        for s in [f'是我{a}看错了，{b}的安排没什么问题。',f'他{a}说错了，{b}才改过来。',
                  f'不是{a}，是{b}，这两次活动的名称不一样。',f'他让我们{a}和{b}都留着时间。',
                  f'{a}的课不对，{b}那一场排的是别的内容。',f'我{a}记错了，{b}的时间你也核实一下。']:
            yield 'adverb',s,(s,)



def combinations():
    for p,a,b,u,v,n,m in [
            ('迎新要','橘子','苹果','袋','箱','两','三'),
            ('我想拿','扣子','别针','盒','包','六','两'),
            ('班里要','吉他','长笛','把','支','九','八'),
            ('咱们订','包子','馒头','笼','个','十','七'),
            ('请拿','印章','笔记本','套','本','十二','九'),
            ('订','茶叶','糖果','包','盒','五','三')]:
        for mark in ('不对','呃，我说错了','噢不'):
            x=f'{p}两{u}{a}{n}{v}{b}，{mark}，{b}{m}{v}，{a}还是两{u}，纸巾一包。'
            yield 'counts',x,(f'{p}两{u}{a}{m}{v}{b}，纸巾一包。',)
    for p,verb,n,m,u,group in [
            ('读书会','来了','三十','十九','人','报名'),
            ('嘉宾','到场','十二','十','位','邀请'),
            ('新生','报到了','三十六','二十八','人','入选'),
            ('社团','参加了','十','八','家','登记'),
            ('申请表','交上来','十六','十四','份','预计'),
            ('学生','到会','二十','十九','名','受邀')]:
        for mark in ('嗯','不对','呃，等一下'):
            x=f'{p}总共{verb}{n}{u}，{mark}，{n}是{group}的，{verb}{m}{u}。'
            yield 'tally',x,(f'{p}总共{verb}{m}{u}，{n}{u}是{group}的。',)
    for prefix,a,b,c,d,rest in [
            ('我来一杯','冷','温','大杯','小杯','加两颗糖'),
            ('我想要一份','微辣','中辣','大号','中号','配一碗汤'),
            ('买一件','蓝色','黄色','小号','大号','带上围巾'),
            ('要一杯','原味','蜜桃味','小杯','中杯','再加珍珠'),
            ('选一件','大号','小号','红色','蓝色','配围巾'),
            ('咱们订一杯','常温','冰镇','大杯','中杯','加一份牛奶')]:
        for a1,a2 in [('不对','等等还是'),('噢不','等一下换成'),('呃，我说错了','最后就要')]:
            x=f'{prefix}{a}的，{a1}，{b}的，{c}，{a2}{d}，{rest}。'
            yield 'modifiers',x,(f'{prefix}{b}的，{d}，{rest}。',)
    for topic,a,b,c in [
            ('茶话会','周一','周二','周三'),('见面会','上午十点','九点','下午三点'),
            ('签售会','下周五','下周四','下周六'),('答辩','星期天','星期一','星期三'),
            ('培训班','八点半','九点','十点半'),('唱歌比赛','后天','明天','今天')]:
        for mark in ('不对','呃，我说错了','噢不'):
            x=f'{topic}原先安排在{a}，我核对一下，{b}，{mark}，最终确定在{c}，地点照旧。'
            yield 'schedule',x,(f'{topic}最终确定在{c}，地点照旧。',)


def scoped_tests():
    for name,x,t in combinations():
        yield name,x,t
        for j,s in enumerate(CAUTION):
            x1=s.format(x.rstrip('。'))
            yield 'hold'+str(j),x1,(x1,)
    for x in (
        '早上我买了一杯热的，他说不对，买冰的，中杯，等等还是大杯，加两颗糖。',
        '我来两杯，一杯热的，哦不，要冰的，中杯，等等还是大杯，另一杯常温。',
        '我想要一杯常温的，嗯，冰的也不错，中杯大杯我都要。',
        '客人一共来了十位，诶，十位是报名的，来了八位没报名的。',
        '客人一共来了十位，诶，十是报名的，另外还来了八位旁听的。',
        '甲队一共来了八人，八人是报名的，乙队来了六人。',
        '研讨会原先定在下周二，我看一下，周四，不对，最后定周日的那场是在市里。',
        '我不确定是周六还是周日，我看一下，周三，不对，最后定周五吧。',
        '他说原来定在周三，我看一下，周二，不对，最后定周四。',
        '先不要改，培训原来定在明天，我查一下，后天，不对，最后定今天。',
        '假如我要两个红薯三根黄瓜，不对，黄瓜两根，红薯还是两个。'):
        yield 'contrast',x,(x,)


def evaluate(editor,revise,details=False,*,extended=False):
    from time import monotonic
    start=monotonic()
    rows=list(scoped_tests() if extended else examples())
    assert len(rows)==len(set(letters(x) for _,x,_ in rows))
    vectors=[]
    scores=defaultdict(Counter)
    examples_bad=[]
    for key,x,ys in rows:
        y,trace=revise(editor,x)
        assert not any(v and 'fallback' in k.casefold() for k,v in trace.items())
        blind=ys==(x,)
        same=letters(y)==letters(x)
        good=same if blind else any(letters(y)==letters(z) for z in ys)
        changed=not same and not good
        for group in ('protected' if blind else 'correction',key):
            scores[group].update(n=1,exact=int(good),changedWrong=int(changed),unchanged=int(same))
        if not good:
            examples_bad.append((key,x,y))
            if details and (not blind or scores[key]['changedWrong']==1):
                print(key,x,' -> ',y)
        vectors.append((key,x,y))
    print(len(rows),round(monotonic()-start,2),scores['protected'],scores['correction'],flush=True)
    return dict(cases=fingerprint(rows),outputs=fingerprint(vectors),summary=scores,misses=examples_bad)


if __name__=='__main__':
    assert __debug__
    root=Path(sys.argv[1])
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor,revise
    from bench19 import runtime
    e=Editor(root/'model',backend='cpu',threads=3)
    save(Path(sys.argv[2]),dict(model=e.config['checkpoint'],files=runtime(root),additional=evaluate(e,revise,True,extended=True),**evaluate(e,revise,True)))
