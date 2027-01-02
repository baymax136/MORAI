"""Third context curriculum. Train scope and copying in the same paragraph.

Use real train-side phrases and disjoint noun families in a bank of templates.
Counterexamples pair a genuine short form with a semantically similar but
distinct long form. No previous test case, ASR output or 4B response is read.
"""
from pathlib import Path
from collections import defaultdict
import random,re,sys
from dataset19 import Samples,lexicon,backgrounds,SEED,h
from field19 import load,digest,save
from long19 import MIDDLE,LOCAL,ANCHOR,INTRO,TAIL,FRESH
from mentions19 import groups
from spans19 import result

FORWARD=(
    '#下面那幅图有点小|这次我买过一套#|#已经在路上了|#那一页你再翻回去|和大家分享一下#|刚才给你看的其实就是#|'
    '我在门口听到有人在讨论#|#我们上周验收过一次|昨天有人推荐我试试#|找到了旧版的#|这边刚收到#|'
    '这个视频是讲#的|表格第一行填了#|我把#的照片给你看看|在家里给大家试试#|最近一直在跟进#|昨天折腾了一天#|我转过来的图片里有个#|'
    '你还记得上回我跟你说的#吗|其实#也可以自己做|你们有没有注意到#|楼上放的是#|我刚才提的是#|您搜搜看#|'
    '你看过这种#没有|你们明天有时间看看#吗|这个#是上周带回来的|我刚才说的那个#就在桌上|能不能帮忙处理一下#|'
    '咱们说的是同一份#|#的规格没写清楚|那台#具体是哪一年买的|我先讲下#的使用过程|我看他一直在用#|'
    '按你说的我去看过#|能不能从网上查到#的资料|这几年做得多的是#|对了我手里有套#|你手里那个#还有吗').split('|')
BACK=(
    '你能指给我看#在哪里吗|#的具体情况待会再说|我想补充一下#的细节|原来#是这么回事|#怎么用来着|#这边有没有更新|'
    '说到#突然又想起一件事|我把#的图片放在后面了|还有一个问题就是#怎么处理|这里面#就是关键|#的事我会跟他说|'
    '既然提到了我就把#介绍一下|看到没有这就是#|#其实跟普通的差得挺远|这么说起来#挺有用的|说的正是#|'
    '刚提到的#有没有说明书|#好像没带过来|那边的#取到了吗|这个#怎么拆开看呢|#能不能先试一下|#只剩最后一份了|'
    '原来刚才看的是#|还是先说说#吧|我觉得#的说明不太好懂|刚才说的#我已经记下来了|再看看#的细节|'
    '说完这个咱们还得回头看#|#跟我平时见的有点不同|刚才大家提到的#说的也是这个|#应该在哪里找|'
    '其他的先放一放我再问一下#|刚才拍到的#现在看得清楚吗|我问的是那份#|#的说明我回头发给你|'
    '我一直用的就是这款#|好像刚才说的是#|我再看一下刚才那个#|这里有一处#要特别注意|#这回能用了吧').split('|')
REFER=(
    '我说的#指的就是这个|刚才说的#是同一件|我问的#和你给我看的完全一致|就是你手里的#|这是我前面讲到的#|'
    '用的还是刚才那份#|特意把原先那套#翻出来了|刚拿到的#我得带回去|上面讲的#要去哪儿找|你说的#有电子版吗|'
    '我想看看同一款#还有什么规格|#那个地方你再标一下|你说那套#还在吧|我指的是刚才提过的#|#就是我想找的那个|'
    '能不能把刚刚讲的#重新展示一下|还有开头提到的#呢|那套#昨天刚用过|还是刚才那个#我想再确认一下|刚才看过的#质量如何').split('|')
NEGATIVE=(
    '这是省略的说法|他经常省略几个字叫|我们一直叫它|那套品种更多|我只要简写|就这么说也可以|牌子上写得更短|'
    '我习惯叫它|大家习惯简写为|前面的用完整名字|后面只写|不用再加字了|后面我故意说得短|他那边的只是|'
    '这次单独看旁边那份|上回那一家叫|另外一种叫|不过仓库那套是|这里并排放着|我说的是另一个|一般会省掉中间几字|'
    '可旁边有个同名的|我这边的是|我还留着一份|我同事手里的是|那次看的是|他们另外还买了|这回不看它了|'
    '那是前两年的|跟刚才那款不同|不是刚才那个|还有件不相关的事|还有一处|后面的内容跟它没关系|回到原来那份|'
    '发音很像的那个|前面那句是他说的|这是原话|旁边那个我另有安排|我只说缩写|后面那个别动').split('|')
SEPS=('，','，','。','。','。','？','；','！')
PARTS=('说明','手册','方案','网点','展板','讲义','照片','附件','文件','封面','档案','装置','部件','工具','面板',
       '记录','课程','专题','展馆','资料','服务','日志','登记册','工单','报告','表格','图纸','导览','商品','介绍')
ADJECTIVES=('家用','大型','数字','区域','老年','青年','智能','公共','城市','社区','乡镇','便携','移动','儿童','室内',
            '实验','商业','综合','常用','户外','城市','社会','公益','公共','传统','实用','文化','基础','初级','工业')
FORBID=re.compile('[没不莫无勿别否他她我你它咱谁姓数几零一二三四五六七八九十百千万亿两]|地方|原来|还有|老师|公司名|联系人|姓名')


def mining(work,terms):
    eligible={t for t,n,pos in terms if n>=5 and not FORBID.search(t)}
    bank=[]
    for sentence in backgrounds(work):
        if not re.fullmatch('[一-鿿]{9,51}',sentence):
            continue
        for offset in range(len(sentence)):
            for k in range(min(10,len(sentence)-offset),1,-1):
                t=sentence[offset:offset+k]
                if t in eligible and sentence.count(t)==1:
                    bank.append((sentence[:offset]+'#'+sentence[offset+k:],t))
                    break
    return bank


def generate(work,parent,total=119000):
    terms,idx,alts=lexicon(work,parent)
    rng=random.Random(SEED+9277)
    pick,ratio=rng.choice,rng.random
    root=work/'linked'
    gen=Samples(root,'context')
    real=mining(work,terms)
    phrases=[(s,t) for s,t in real if len(t)>=3]
    background=[s for s in backgrounds(work) if re.fullmatch('[一-鿿]{10,22}',s)]
    domains=groups()
    banks=[[s.split() for s in z] for z in FRESH]
    original=[]
    used={x:set()for x in ('valid','train')}
    for home in [work,work/'long']:
        reg=load(home/'text-context/registry.json')
        for part in reg:
            used[part].update(reg[part])
        original.append(load(home/'text-context/examples.json')['train'])
    explicit=[t for t,n,pos in terms if 5<=len(t)<=12 and n>=3 and not FORBID.search(t)]
    nouns=[t for t,n,pos in terms if 2<=len(t)<=5 and n>=23 and pos=='n' and not FORBID.search(t)]
    print('mined',len(real),len(phrases),'bases',len(explicit),len(nouns),flush=True)
    assert len(phrases)>500 and len(explicit)>500
    def save_case(stage,s,mode,at,tag):
        if not 8<=len(s)<=93:
            return
        other='train' if stage=='valid' else 'valid'
        if {h(s),h(result('context',s,mode,at))}&used[other]:
            return
        gen.add(stage,s,mode,at,tag)
    for stage,limit in [('valid',6600),('train',total)]:
        while len(gen.splits[stage])<limit:
            if stage=='train' and ratio()<.24:
                s,m,a=pick(pick(original))
                save_case(stage,s,m,a,'replay')
                continue
            t=ratio()
            real_frame=None
            if t<.16:
                real_frame,term=pick(phrases)
            elif t<.30:
                term=pick(explicit)
            elif t<.48:
                term=pick(ADJECTIVES)+pick(nouns)+pick(PARTS)
            elif t<.65:
                term=pick(ADJECTIVES)+pick(nouns)+pick(nouns)+pick(PARTS)
            elif t<.80:
                term=''.join(pick(v) for v in pick(banks))
            else:
                left,middle,right,unused=pick(domains)
                term=pick(left)+pick(middle)+pick(right)
            if (int(h(term)[:6],16)%17==1)!=(stage=='valid') or not 3<=len(term)<=13:
                continue
            spelling=bool(len(term)<=4 or ratio()<.115)
            neg=ratio()<.43
            mode=0 if neg else 2 if spelling else 1
            category=''
            if spelling:
                a=rng.randrange(len(term))
                b=a+1
                options=alts[idx.p.get(term[a],('',))[0]][:38]
                if not options:
                    continue
                short=term[:a]+pick(options)+term[b:]
                if short==term:
                    continue
                category='sound'
            else:
                k=rng.randint(2,min(len(term)-2,8))
                a=rng.randint(1,len(term)-k-1)
                b=a+k
                short=term[:a]+term[b:]
                category='middle'+str(k)
            if real_frame:
                category='mined'
            left=real_frame or pick(FORWARD if ratio()<.82 else LOCAL)
            right=pick(BACK if ratio()<.76 else LOCAL)
            sep=pick(SEPS)
            fore=ratio()<.55
            link=pick(MIDDLE if ratio()<.70 else background)+pick(SEPS) if ratio()<.6 else ''
            if ratio()<.09:
                link+=pick(('我在找','旁边也放了一份','上面还有','我回来取'))+pick(nouns)+pick(SEPS)
            first=(pick(INTRO) if ratio()<.4 else '')+left
            last=right
            if neg:
                kind=rng.randrange(9)
                category='preserve'+str(kind)
                if kind in (0,1):
                    short=term
                elif kind==2:
                    short=pick((term[:2],term[-3:],term[:3],term[-2:],pick(nouns)))
                elif kind==3:
                    short=pick((term[:2]+pick(nouns),pick(nouns)+term[-2:]))
                elif kind==4:
                    short=pick(nouns)
                elif kind==5:
                    first=pick(('我记得之前那个是','上次记的是','南边的叫','仓库里的是'))+'#'
                    last=pick(('这回用的是','这边另有','北边那套是','这边还留了'))+'#'
                else:
                    link+=pick(NEGATIVE)
            elif ratio()<.44:
                last=pick(REFER)
            elif ratio()<.25:
                last=pick(ANCHOR)+last
            if not fore:
                first,last=last,first
            begin=first.replace('#',term if fore else short)+sep
            right=link+last
            whole=begin+right.replace('#',short if fore else term)
            if ratio()<.26:
                whole+=pick(TAIL)
            whole+=pick(('。','。','？','！','','。'))
            f=first.index('#')
            g=len(begin)+right.index('#')
            i,j=(f,g) if fore else (g,f)
            at=(i,i+a,i+b,i+len(term),j,j+len(short)) if mode else ()
            assert whole[i:i+len(term)]==term and whole[j:j+len(short)]==short
            save_case(stage,whole,mode,at,category)
    gen.finish()
    save(root/'mining.json',dict(source=digest(Path(__file__)),total=len(real),
             replay=[digest(z/'text-context/examples.json') for z in (work,work/'long')]))


if __name__=='__main__':
    assert __debug__
    generate(Path(sys.argv[1]),Path(sys.argv[2]))

