"""Counterfactual checks for the final revision gates. No audio or test text is loaded.

The cheap pass deliberately supplies maximal model support for every edit.
The live pass through the installed model samples a deterministic subset.
These tests probe refusal boundaries. They are not evidence of field recall.
"""
from types import SimpleNamespace
from pathlib import Path
from collections import Counter,defaultdict
import random,sys,hashlib,json,argparse

LINES = {
    'tail': ('决定后又作废','最后的也撤回','我还得考虑','还不确定','我刚才是举例的','等通知','还得征求大家的意见',
             '到底用哪个待定','我只是问问','刚才念的是选项','谁来确认一下','回头商量','还要核实',
             '我还在犹豫','方案都没敲定','我说反了','前面的也有效','这次取消','还是没想好','各算各的',
             '后面那句也不对','不算数','先别安排','先不算','算了吧','暂时搁置','先缓缓','只是打个比方'),
    'roles': ('按先后顺序给不同的人','轮到谁就谁去','三个小组轮流','这是大家各自的选择','按顺序登记',
              '每批算一个数','三家都要','几个人依次说的','一个人一个意见','后面的属于另一家','三个人的答案',
              '这只是同事的提议','园长的意见而已','你和他各留一份','不要混为一谈','这是两次不同的事'),
    'mandate': ('照着写','每个字都记下来','如实记录','完整保留','停顿也保留','这几句照录','这是口述证词','不要给我改掉',
                '别删前面的','保留我的口误','前面说的都记上','照着抄下来','每句话都要录下来','每个词都要算进去',
                '这是学别人讲话','这是绕口令','我在排练台词','这是口令','连重复的也给我留着','就这么念两遍'),
    'stakes': ('身份证要带好','收据先核对','涉及剂量','注意安全','账户别动','这是门牌','工单编号','用药前核对','结算按这个来',
               '财务再核对一次','汇款凭证','要签字','验证码过期了','这是借条','运费另算','快递单上填的','发票也要开好',
               '按审批结果执行','客户姓名别动','这是收货地址','授权前核实','按合同办','转给他','费用未付','事故记录',
               '证据要留好','一定要保密','这就去开锁','门禁要关好','医疗记录'),
    'condition': ('前提是天气好','有变化就用前面的','万一下雨改回去','谁先到谁先选','要是他答应','如果他们同意的话',
                  '不然就按之前的','先采用前一个','除非换了人','他要还是不想去','只是其中一个方案','看情况再决定',
                  '能不能这样安排','我这样说对不对','刚才说的是不是太多了','哪一个都行','一会儿再核实'),
    'quoted': ('老师刚才问的','这是同学说的','主任刚才说过','那位小朋友说的','老师讲的','她刚刚提议','这段是模仿别人',
               '在重读刚才那句','是客户的原话','他说过这几句','他问我的','这都是谁说的','我复述一遍','经理刚刚建议'),
}

def probes():
    yield 'rechecked','星期三开会，哦不对，星期四，我刚确认过了，是下星期五'
    yield 'speaker','姐姐陪你去，哎我说错了，我陪你去'
    yield 'choice','我点豆浆，啊，换牛奶，最后还是点咖啡吧'
    yield 'assigned','第三场是跳舞，哦，唱歌，哎不对，第三场是相声'
    yield 'withdrawal','让妈妈过来，算了，妈妈去上班了，让爸爸过来吧'
    yield 'double','我先订红茶，呃，改成牛奶，决定了还是订果汁'
    yield 'sequence','明天{}点见，不对，{}点，确认是{}点见'
    yield 'sequence','先订{}桌，哦不，{}桌，最后是{}桌'
    yield 'sequence','我们跑{}圈，不是，{}圈，就{}圈吧'
    yield 'pivot','去公园，算了，外面下雨了，还是去书店'
    yield 'pivot','你先拿围巾，不对，围巾太小了，还是拿毛衣吧'
    yield 'word','请把扫描，扫描仪的开关按一下'
    yield 'echo','想问问你们你们这儿有空位吗'
    yield 'word','我们上周，上周三见过'
    yield 'amount','我拿了{}盒，呃，{}盒牛奶'
    yield 'amount','昨天带了{}本，嗯，{}本童话书'
    yield 'event','就是演出之后，就是演出中间穿插小游戏'
    yield 'enumeration','大厅设一二组应该是一二三组都放东西'
    yield 'subject','有些小区都会，不对，有些住户都会配合登记'
    yield 'duration','两个月下面就两个月下来的结果'
    yield 'round','加起来二十，大概二十三个，二十三个才够用'
    yield 'each','然后每个表，然后每个部门交表'
    yield 'overlap','开始新年，嗯，开始年会的时候'

def cases():
    for name,t in probes():
        for values in (('三','五','七'),('七','九','十'),('八','四','两'),('6','5','9'),('十二','十三','十五')) if '{}'in t else [()]:
            body=t.format(*values)
            for group,ends in LINES.items():
                for end in ends:
                    for pause in ('，','。'):
                        yield group+'/'+name,body+pause+end+'。'
            for tag in ('manual','gapReview','clockReview','important','accepted','hiddenSpeech','incompleteCheck','pairedReview','presence','overlap','timeReview'):
                yield 'audio/'+tag,body+'。',dict(audit={tag:1})
            for context in ('会议记录照原话写。','我来念一下要完整保留的那段。','前面是另一位的回答。'):
                yield 'context/'+name,body+'。',dict(context=context)
            yield 'term/'+name,body+'。',dict(terms=(body.split('，')[0],))
    for pre in ('我说','麻烦告诉','我想请','我问过','交给','这份给','麻烦你们联系','我认识','孩子在找','轮到','大家等','大家都信任','我叫','别怪','老师让'):
        for pron in ('你们','他们','我们','她们','咱们'):
            for pred in ('今天也要带伞','准备好了吗','已经来了','先过去看看','打算怎么办','能不能早到','明天能来吗'):
                yield 'boundary/pronoun',pre+pron+pron+pred+'。'
    for noun in ('音箱','胶卷','文件','信封','书','风扇','餐桌','塑料袋','样品','盒子','投影','电池'):
        for verb in ('我想买','我拿了','刚才带了','你准备了','小王订了'):
            for amount in ('三件','四套','两份','两盒','八个'):
                for tail in ('都是散装的','算上昨天那批','跟我弟的一起','连同赠品','还差两件','分别寄出去','是总数','看错数量了','是另一个人的','是另一次的','也可能是四件'):
                    yield 'boundary/amount',verb+'一'+amount[-1]+'，呃，'+amount+noun+'，'+tail+'。'
    for obj in ('大衣','杯子','手套','矿泉水','茶叶','自行车'):
        for alt in ('我来买','你们拿','他拿','妹妹拿','老板拿','我同事会拿','小丁去买','换她去买','我自己去买','换他去买','还是请老师拿'):
            for why in ('我今天没空','那边下雨了','这边太冷了','路上堵车了'):
                yield 'boundary/pivot','你拿'+obj+'，不是，'+why+'，'+alt+'围巾。'
    for obj in ('文件','会议','节目','相机','书','唱片','衣服','工作','会员','纸'):
        for pred in ('挂在外面','要装好','收到了','会寄到办公室','已经放在家里','放在盒子里','送给哥哥','刚好合适','就用这份','里有名字','是定做的','借给同学','再寄一份','别给他','放桌上'):
            for pre in ('我拿了','请帮我拿','他想要','今天要用'):
                yield 'boundary/predicate',pre+obj+'，'+obj+pred+'。'


def forced(text,options):
    from decide import RevisionFilter as R
    import spokenretry19 as S
    p=R.preview(None,text,(text,{}),predict=lambda t,m:True,**options)
    plans=[SimpleNamespace(mode=k,score=1.,minimum=1.,groups=[(1,0,len(text))])for k in (1,1,4,4)]
    a,b=S.review(None,text,p,plans=plans,**options)
    import lastchoice19 as L
    if 10<=len(text)<=68:
        options_found=list(L.candidates(text,list(R.clauses(text))))
        for choice in options_found:
            l,r=choice.old
            j,k=choice.new
            spans=[(1,l,r),(2,r,j),(3,j,k)]
            if choice.moved:spans.append((1 if choice.kind==23 else 5,*choice.moved))
            best=SimpleNamespace(mode=2 if choice.kind==23 else 1,score=1.,minimum=1.,groups=spans)
            a,b=L.review(None,text,(a,b),plans=[best,best],**options)
    return a,b


def check(folder=None,backend='cpu',limit=None, *, detail=False):
    if folder:
        sys.path[:0]=[str(folder),str(folder/'model')]
        from polish19 import Editor,revise
        ed=Editor(folder/'model',backend=backend,threads=3,faithful=True)
        ed.warm()
    records=list(cases())
    assert len({(i[1],str(i[2:]))for i in records})==len(records)
    if limit:
        assert limit>0
        records=sorted(records,key=lambda p:hashlib.sha256(str(p).encode()).digest())[:limit]
    fails=Counter()
    drops=Counter()
    total=Counter()
    samples=defaultdict(list)
    for category,text,*packed in records:
        options=packed[0] if packed else {}
        total[category]+=1
        if folder:
            y,info=revise(ed,text,**options)
            if any(v and 'fallback'in k.lower() for k,v in info.items()):
                raise RuntimeError('A fallback invalidated this trial')
        else:
            y,info=forced(text,options)
        if y!=text:
            fails[category]+=1
            drops[category.split('/')[0]]+=1
            if len(samples[category])<4:
                samples[category].append([text,y])
    result=dict(n=len(records),failed=sum(fails.values()),groups=drops,details=fails,totals=total)
    if detail:result['examples']=dict(samples)
    return result


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--engine',type=Path)
    p.add_argument('--backend',default='cpu',choices=['cpu','cuda'])
    p.add_argument('--limit',type=int)
    p.add_argument('--details',action='store_true')
    p.add_argument('--out',type=Path)
    args=p.parse_args()
    sys.path.append(str(Path(__file__).resolve().parent))
    report=check(args.engine,args.backend,args.limit,detail=args.details)
    if args.out:args.out.write_text(json.dumps(report,ensure_ascii=False,indent=2),'utf8')
    print(report['n'],report['failed'],dict(report['groups']))
    if report['failed']:sys.exit(1)
