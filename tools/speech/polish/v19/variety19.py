"""Second pass. Free-form leading/trailing speech and explicit near-miss contrasts."""
import random,re,sys
from pathlib import Path
from collections import defaultdict
from dataset19 import SEED,lexicon,backgrounds,h,Samples
from corrections19 import (make,cue,slots,NUM,FOOD,PEOPLE,OBJECT,PLACE,PERIOD,TIME,ACTION,CUES,SWAP,
                            GUARD,NEG_END,REST,AMBIG,FILLERS,REASON,split,words,INTRO)
from spans19 import result
from field19 import load

NEW=split('我说岔了|停我刚弄错了|不是那个|等会儿|我换个说法|不是这个意思|不行不行|我想改下|重讲|我改个主意|准确点说|'
          '这不对|哎不对啊|不对诶|抱歉刚才口误|哦我讲差了|我刚又对了下|我记混啦|哎我叫错了|记差了|我刚念反了|'
          '哦刚说的是以前的|停一下我再看看|算错了|哎看错了|口误了|改一下啊|更准确地说|那个不算|我的意思其实是|我收回|'
          '把刚才的划掉|按新的来|刚才的不算了|对不起我一下子记岔了|我重新报一次|等我看完|我把方向说反了|数字报错了')
SIMPLE=split('，啊不，|，不是，|，呃不是，|，说错了，|，不对，|，算了，还是|，等下，应该是|，不，换|，哎不，|，不对|，哦，是|，我说反了，|，改成|，改为|，我想起来了，应该是|。等等，是|。等下，|，等一下，|，我讲错了，|。呃不，')
MULTI=split('又不对|不不不|这个也不对|再改下|我刚才看岔了|等我看清楚|等一下我算算|我最后选|不行不行|重新讲一遍|还是不合适|刚才搞错了|算了算了|稍等|我再确定一下|先等等|我又看了看|又念错了|等一下我决定了|刚才都不对|咱们再改一次|不好意思')
HARD=split('你说错了也不要紧|我的意思不是这样|你是不是搞错了|没有算错吧|说错了要纠正|他刚刚是说错了|他提醒我别搞错了|'
           '我说的不对吗|算了没事|我还没想好|我要是不对你就说|等一下先别说|说错的那个|对不对|可以吗|不对也没事|'
           '不对就再重做|这个是不对的|他觉得不对|他又去改成|我都快记错了|不不我不是那个意思|不是你说的|'
           '并不是说|这不是|这是两回事|我原本说的是|前面那个|我在考虑|能不能|等一下他们|你也可以说|如果时间对不上就|'
           '等一下就去|他叫我再说一遍|我刚没说错|到时候再说|要是错了呢|我还以为是|有两种选择|你说呢|'
           '是不同地方|看情况|他们最后选的是|我都要|这句先留下|没必要改成|谁说要改成|我不想改成|千万不要改成|他让老同学换成')


def spoken(work):
    seq=backgrounds(work)+[r['expected'] for r in load(work/'speech19/manifest.json')]
    lines=[]
    for s in seq:
        for t in re.split(r'[\s，。、,；！?：]+',s):
            if not re.fullmatch('[一-鿿]{6,64}',t):
                continue
            lines.append(t)
    return sorted(set(lines))


def clean_tail(rng,core,aux):
    pick=rng.choice
    pre,op,values,tail=slots(rng,aux)
    body=pre+op+pick(values)+tail
    act=pick(ACTION)
    person=pick(PEOPLE)
    return pick([pick(core)[:rng.randrange(5,23)],body,person+pick(['想','不想','还要','负责','还得','要','喜欢','平常会','今晚要'])+act,
                 pick(['记得','有时间就','然后','还是','别忘了','明天早点','他们还会','等我回去再','接着','已经约好去','之后'])+act,
                 pick(REST),pick(AMBIG)+body,pick(PLACE)+pick(['离得远','没人了','还有空位','开门了','今天休息','有点儿远','还没开门'])])


def wrap(rng,s,mode,at,tag,lines,lex):
    pick=rng.choice
    start=end=''
    if rng.random()<.30:
        start=pick([clean_tail(rng,lines,lex),pick(INTRO),pick(lines)[:rng.randrange(5,18)]]).rstrip('，')+pick('，，。')
    if rng.random()<.73:
        s=s.rstrip('。！ ')
        end=pick(['，','。','，','，','；',',','。'])+clean_tail(rng,lines,lex)+pick(['','。','。','。','！'])
    if at:
        at=tuple(p+len(start) for p in at)
    return start+s+end,mode,at,tag


def noise_repair(rng,lex,lines,index,variants):
    pick=rng.choice
    line=pick(lines)
    size=min(len(line)-1,pick([1,2,2,2,3,3,4,5,6,7]))
    i=rng.randrange(len(line)-size+1)
    left,right=line[:i],line[i+size:]
    target=line[i:i+size]
    old=pick(lex)
    if rng.random()<.62:
        j=rng.randrange(size)
        sounds=index.p.get(target[j])
        choices=[c for c in variants[sounds[0]][:25] if target[j]!=c] if sounds else []
        c=pick(choices or pick(lex))
        old=target[:j]+c+target[j+1:]
    if rng.random()<.32:
        left=pick(['我说的','帮我写','我念一下，','就说是','应该是','咱们','然后','我想说的是','请把',''])+left
    if rng.random()<.24 or old==target:
        return left+old+'，'+pick(HARD+AMBIG)+pick(['，',''])+target+right,0,(),'confusable'
    bridge=pick([cue(rng),pick(SIMPLE),'，'+pick(NEW)+'，'])
    if rng.random()<.27:
        bridge+=pick(SWAP)
    if rng.random()<.28:
        bridge+=pick(lex)+'，'+pick(MULTI)+'，'
    a=len(left)
    b=a+len(old)
    u=b+len(bridge)
    return left+old+bridge+target+right,1,(a,b,b,u,u+len(target)),'free'


def realistic(rng,lex,lines):
    pick=rng.choice
    lead,frame,values,tail=slots(rng,lex)
    a,b,c=rng.sample(list(dict.fromkeys(values)),3)
    prefix,old,actual=lead+frame,a,b
    link=pick([cue(rng),pick(SIMPLE),'，'+pick(NEW)+pick(['','，','，'])])
    if rng.random()<.45:
        link+=pick(SWAP)
    tag=pick(['absorb','absorb','replace','short','echo','again','last','last','explain','reason','repeat','number'])
    moving=''
    suffix=''
    if tag=='number':
        unit=pick(words('张 箱 部 把 卷 杯 袋 万 份 折 公斤 套 双 本 天 周 克 袋 只 斤 元 罐'))
        a,b=rng.sample(NUM,2)
        old=a+unit
        actual=b+unit
        moving=pick(OBJECT+FOOD)
        prefix=pick(['麻烦给我多拿','给我准备','留下','先来','还得买','请拿','我打算买','只要','帮我买','预备','订','订好','我还想加','只需要','一起买','准备'])
        suffix=pick(['才对','就好','就行','够了','就够','才行',''])
    elif tag=='repeat':
        prefix=lead
        old=frame+a+tail
        actual=frame+b+tail
        suffix=pick(['，'+a+'给另外那个人','，'+a+'是下一班的','，'+a+'不是今天用的','，'+a+'那是别人的','，'+a+'不行','，'+a+'不要了','，'+a+'明天再说'])
    elif tag=='reason':
        old+=tail
        actual+=tail
        link+=pick([a+'不方便',a+'好像不行了',a+'那天不行',a+'弄不了',a+'我记错了','好像有点晚了','看错了','我看下','刚才说错了','时间来不及了','他有别的安排','就剩下这些了','后面还有事情','太晚了','我觉得那样不合适'])+'，'+pick(['改成','改为','还是','换成','要不就','最后选','我想选','就',''])
    elif tag=='last':
        prefix=lead
        same=frame if rng.random()<.73 else ''
        if not same:
            prefix+=frame
        old=same+a+tail
        link+=same+c+tail+pick(['，','。'])+pick(MULTI)+pick(['，','，',''])+pick(['','我决定','最后就','还是','最后','确定','应该是','那就',''])
        actual=same+b+tail
        suffix=pick(['吧','就好','就这样','，就它了','，定了','，确定了','，别再换了',''])
    elif tag=='short':
        moving=tail
        suffix=pick(['就行','就行了','才对','就可以了','吧','就行吧','就够了','没错','才是','就好',''])
    elif tag=='echo':
        moving=tail
        prefix=lead
        old=frame+old
        actual=frame+actual
    elif tag=='replace':
        old+=tail
        actual+=tail
        if not tail:
            tail=pick(['那件','那款','了','的','那边','来做','这台','以后','之前','开始','到','到场'])
            old+=tail
            actual+=tail
    elif tag=='again':
        old=frame+old+tail
        prefix=lead
        actual=frame+actual+tail
        if rng.random()<.4:
            old=prefix+old
            actual=prefix+actual
            prefix=''
    elif tag=='explain':
        old+=tail
        actual+=tail
        suffix='，'+pick([a+'那是昨天',a+'不要',a+'才是备用的','不是'+a,a+'还得留着',a+'是下一次的','别用'+a,'我把'+a+'说错了'])
    else:
        moving=tail
    if rng.random()<.25:
        intro=pick(INTRO)
        prefix=intro+prefix
    if rng.random()<.70:
        suffix+='，'+clean_tail(rng,lines,lex)
    sentence=prefix+old+moving+link+actual+suffix+pick(['。','。','','！'])
    if rng.random()<.21:
        if rng.random()<.35:
            return pick(GUARD)+'，'+sentence,0,(),'quoted'
        return sentence.rstrip('。！')+'，'+pick(NEG_END)+'。',0,(),'pending'
    p=len(prefix)
    e=p+len(old)
    q=e+len(moving)
    u=q+len(link)
    return sentence,1+int(bool(moving)),(p,e,q,u,u+len(actual)),tag


def natural_negative(rng,lex,lines):
    pick=rng.choice
    lead,frame,pool,tail=slots(rng,lex)
    a,b,c=rng.sample(list(dict.fromkeys(pool)),3)
    x=lead+frame+a+tail
    y=frame+b+tail
    kind=rng.randrange(10)
    if kind==0:
        s=pick(lines)+pick(['，','。'])+pick(lines)
    elif kind==1:
        s=pick(lines)+'，'+pick(HARD)+'，'+pick(lines)
    elif kind==2:
        s=pick(['如果','假如','他问','你说','要是','到底是','你是说'])+x+'，'+pick(['还是','或者','还是说','是不是'])+y+pick(['？','，我不清楚。','，先空着。','吗','。'])
    elif kind==3:
        s=x+'，'+pick(['等一下','等等','不行','不是','不对','别弄错','他不是','根本不是','说错了','其实是'])+pick(lines)
    elif kind==4:
        s=x+pick(['，也','；他','，她','。后来才','，原来','，他那边','，另一组','，上次','，另一个','。那天他们','，对方','，并不是','，同时','，我还想','，说好了今天'])+y+'。'
    elif kind==5:
        s=x+'，'+pick(['不是','而不是','不能','不是说','都别','不是要','不是指','不必'])+y+'，'+clean_tail(rng,lines,lex)
    elif kind==6:
        s=pick(['写','选','我说','这一段是','版本','编号','名字是','账号是','他说的是'])+a+'，不是'+b+'，'+pick(['别记错了','就用'+a,'是'+a,'不要弄反','一个都别改','你听清楚了吧','不要写成'+b])
    elif kind==7:
        s=x+'，'+pick(['哦','嗯','呃','就','然后','反正','就这样','哎','那个','其实','怎么说呢','你看'])+'，'+clean_tail(rng,lines,lex)
    elif kind==8:
        s=pick(['没说错','我没有说错','别以为我说错了','你说错了也没事','他不对','时间不对','他说得不对','如果说错了','我不是说','我当时就说','我不确定'])+'，'+x+pick(['，再','，然后','，然后才','，最后'])+y
    else:
        s=x+'，'+pick(HARD+AMBIG)+'，'+y+'，'+pick([clean_tail(rng,lines,lex),pick(REST),pick(NEG_END)])
    return s,0,(),'negative'


def generate(work,parent,count=152000):
    terms,index,variants=lexicon(work,parent)
    lex=[x for x,n,p in terms if 2<=len(x)<=5 and n>=4 and p in ('n','vn','l')]
    rng=random.Random(SEED+73)
    data=Samples(work/'round2','revision')
    source=spoken(work)
    for side,n in [('valid',5100),('train',count)]:
        lines=[s for s in source if (int(h(s)[:5],16)%21==1)==(side=='valid')]
        while len(data.splits[side])<n:
            z=rng.random()
            if z<.26:
                item=wrap(rng,*make(rng,lex),lines,lex)
            elif z<.44:
                item=noise_repair(rng,lex,lines,index,variants)
            elif z<.78:
                item=realistic(rng,lex,lines)
            else:
                item=natural_negative(rng,lex,lines)
            data.add(side,*item)
    data.finish()


if __name__=='__main__':
    assert __debug__
    generate(Path(sys.argv[1]),Path(sys.argv[2]))
