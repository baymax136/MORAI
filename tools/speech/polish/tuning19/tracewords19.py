"""Read-only search for a second occurrence of a damaged expression.

The first occurrence is the only admissible source of characters. Nothing
outside this request is searched. A source may be in the explicit history
but the destination must lie entirely within the current turn.
"""
from dataclasses import dataclass
import re
import numpy as np

import guardrail19 as words
import lexical19
import textguard19 as masked
import refer19
import linkednames19
import respect19
import relations19
from decide import RevisionFilter
from boundaries19 import STAKE
from audio18 import LITERAL

RUN=re.compile('[一-鿿]+')
DOC=re.compile(r'[一-鿿，,。！？!?\n]+')
STOP=re.compile(
    r'保留|短称|旧型号|原型号|上一版|前一代|前一条|未标注|打比方|写的字|照这个写|词条|原[话样件文字声名词稿]|以前叫|简称|缩写|故意|特意|同名|重名|同音|谐音|对照|打比方|别名|姓名|人名|'
    r'署名|分开|省略|读成|写成|叫作|怎么写|这两个字|原本|照写|举例|读[音法]|拼音|小名|名字|姓名|外号|'
    r'只写|别改|不要改|不许改|照念|照抄|照[原读录]|打错|记错|说错|发音|姓|代号|单独|缩略|别称|换个|别的|'
    r'同事说|他[说叫]|她[说叫]|那[一]?家|只有|改口|是指|他说|指的是|纠正|句子|转述|笑话|别字|字面|口号|台词|口令|'
    r'一字|留着|词语|称呼|强调|示范|品牌|招牌|注册|署名|地名|校名|单位名|笔名|昵称|网名|网[站址]|电话|'
    r'秘密|口令|身份|公章|协议|银行|过敏|证件|报告|保密|操作|安全|口供|申诉|车次|价格|金额|地址|证实|收据|'
    r'发票|数量|住址|证人|患者|病历|备用|各自|各有|别的|同样叫|一[个边]是|同事|老板|小[王李林杨张赵陈周刘明黄吴]|'
    r'两个|两种|另一|另外|第二|前者|后者|其他|不同|交换|标注|同时|分开|别再|千万|不对|不要|不能|相反|'
    r'但是|未必|未定|反而|算了|撤回|取消|按原|都要|应该是|不是|而是|除了|要是|除非|只要|如果|不一定|这句话|'
    r'外地|外号|别家|两家|对面|隔壁|换一家|爸爸的|上一个|上一条|上条|另外|口头|换了话题|新话题|换话题|无关|扔掉|扔了|'
    r'总共|分别|各[自有]|一份|两台|都在|都去|旁边那|是我[的家]|我家[的有]|[你他她]们?家|[你他她]的')
DANGER=re.compile(r'不|无须|没有|千万|都|各|原来|钱|元[钱整]|剂量|药|账号|帐号|保险|合同|校长|法[律规]|租金|'
                  r'验证码|手术|急救|交警|驾驶|车辆|付款|警察|护士|医生|医院|学校|公司|路口|街道|医院|银行|护照|'
                  r'处方|体检|受伤|密码|开锁|身份证|出纳|网名|快递|居住证|汇款|投资|利率|地名|代号|付费|赔偿')
ROLE=re.compile(r'记者|学者|主任|经理|律师|导演|外号|师[傅父]|同学|老师|先生|女士|家人|同事|客户|亲戚|丈夫|妻子|'
                r'(?:我|他|她|你|大家)叫|[老阿][一-鿿]说|人叫|话说|同姓|[老小][一-鿿]的|[老小][一-鿿]在')
UNFIT=re.compile(r'就是|然后|因为|所以|由于|这里|那里|今天|明天|昨天|下午|上午|现在|上次|事情|这样|那样|如果|'
                 r'我[们的]|他的|你的|咱们|他们|记得|已经|还要|我们|好像|准备|最后|一起|应该|可能|觉得|可以|继续|常常|'
                 r'大家|这[个次些里边]|那[个次些里边]|知道|特别|时候|比较|感觉|真的|其实|一直|没有|那儿|这儿|'
                 r'里面|旁边|活动的|一[个些句点趟下]|先去|方便|怎么|问题|不要|我想|需要|做了|注意|开始|正在|所有|把|有的|很多|不要|当时')
BADTOK=set('的是了着得吗啊嘛吧呢呀嗯哦给去有可她他你咱我谁这那只还再及带都就被把说何叫没哎让但或每已正从请如想要的话在很到也以对会因比而来不做个当给该将太能都爱又才是更并地了大家什么最第跟和与上能这些咯怎能先有每就把问')
NUMBER=re.compile('[零〇两三四五六七八九十百千万亿兆]')
STEP=re.compile(r'[，,。！？!?\n]')
FRONT=re.compile(r'^(?:那[张台卷个条本套双副件款床盒只辆种间批家瓶根箱座支棵袋页部篇把]|这[张台卷个条本套双副件款床盒只辆种间批家瓶根箱座支棵袋页部篇把]|这个|那个|刚才的|关于)?$')


@dataclass(frozen=True)
class Context:
    seq:str
    source:str
    target:str
    a:int
    b:int
    shift:int

    def assemble(self,edit):
        return self.seq[self.shift:self.b+edit.i]+edit.long+self.seq[self.b+edit.i+len(edit.short):]


@dataclass(frozen=True)
class Link:
    a:int
    i:int
    long:str
    short:str
    at:int
    end:int

    @property
    def missing(self):
        return self.long[self.at:self.end]


def read(text,history,terms):
    if (not isinstance(text,str) or not isinstance(history,str) or terms or not 3<=len(text)<=96 or len(history)>88
        or not history and not STEP.search(text[:-1])):
        return
    sep='。' if history and not STEP.match(history[-1]) else ''
    seq=history+sep+text
    if not 8<=len(seq)<=94 or not DOC.fullmatch(seq):
        return
    runs=list(RUN.finditer(seq))
    if not 2<=len(runs)<=3 or len(runs)==3 and len(runs[0][0])>6:
        return
    a,b=runs[-2:]
    if not (4<=len(a[0])<=42 and 4<=len(b[0])<=38
        and b.start()>=len(seq)-len(text) and not a.start()<len(history)<a.end()):
        return
    return Context(seq,a[0],b[0],a.start(),b.start(),len(seq)-len(text))


DISCONNECTED=re.compile(
    r'不(?:是|指|说的?是)(?:同|同样的?)?一(?:件事|个|台|条|家|项|回|座|本|把|部|款|份|段|码事|回事|种)|各说各的|分属|'
    r'分别指|两码事|各自独立|不同(?:人|物|类|个体|对象|单位|品牌)|互不相干|各指|并无联系|不相关|'
    r'换(?:一?个|了)?(?:话题|主题|问题)|说点别的|不相干|另(?:一?个|外的?)话题|旧[型款]号|'
    r'正规名称|正式叫法|不同名称|故意分开|分开(?:来|去)?(?:讲|写|记|说|放)|'
    r'(?:另|上|下|后|前)(?:一?[句段个面条])(?:是|在讲|是讲).{0,12}(?:说|讲|话题|原文)|'
    r'(?:不要|不许|别)(?:再|擅自)?(?:扩写|补全|改名|换词|把.{1,12}统一)')


def expands_term(text,value,terms):
    """Decline insertions that extend a protected compound in this clause."""
    if not terms or not isinstance(value,str) or not isinstance(text,str) or len(value)<=len(text):
        return False
    p=next((i for i,(a,b)in enumerate(zip(text,value)) if a!=b),len(text))
    size=len(value)-len(text)
    if text[p:]!=value[p+size:]:
        return False
    for term in terms:
        if not isinstance(term,str) or len(term)<2:
            continue
        # A short stem covers only the remaining contiguous noun. Other
        # occurrences elsewhere, even on the same line, are independent.
        q=text.rfind(term,0,p)
        if q>=0 and re.fullmatch('[一-鿿]{0,3}',text[q+len(term):p]):
            return True
        q=text.find(term,p)
        if q>=p and re.fullmatch('[一-鿿]{0,2}',text[p:q]):
            return True
    return False


def disconnect(text,history):
    return (isinstance(text,str) and (DISCONNECTED.search(text)
            or isinstance(history,str) and DISCONNECTED.search(history[-384:])))


def protected(c,text,history):
    s=c.seq
    return (any(p.search(s) for p in (STOP,ROLE,LITERAL,STAKE)) or RevisionFilter.literal(s)
          or RevisionFilter.separate.search(s) or respect19.different(text,history)
          or relations19.distinction(text,history)
          or len(set(re.findall(r'[你他她我咱]',s)))>=2
          or len(re.findall(r'[你他她我咱]的',s))>=2)


def clippings(c):
    """Maximal consecutive matches around a single discontinuity."""
    left,right=c.source,c.target
    candidates={}
    for j in range(min(5,len(right)-2)):
        if not FRONT.fullmatch(right[:j]):
            continue
        for i in range(len(left)-4):
            if left[i:i+2]!=right[j:j+2]:continue
            a=2
            while (a<=8 and i+a<len(left)-2 and j+a<len(right)):
                if a>2 and left[i+a-1]!=right[j+a-1]:break
                for n in range(2,9):
                    p=i+a+n
                    if p>=len(left) or right[j+a]!=left[p]:continue
                    k=1
                    while p+k<len(left) and j+a+k<len(right) and right[j+a+k]==left[p+k] and k<6:
                        k+=1
                    hit=Link(i,j,left[i:p+k],right[j:j+a+k],a,a+n)
                    if (len(hit.long)>15 or len(set(hit.short))<3 or c.seq.count(hit.short)!=1
                            or c.seq.count(hit.long)!=1 or hit.long.startswith(hit.short)
                            or len(hit.short)>8 or hit.long.endswith(hit.short)):
                        continue
                    z=c.assemble(hit)
                    if z not in candidates or len(hit.short)>len(candidates[z].short):
                        candidates[z]=hit
                a+=1
    return list(candidates.values())


def spelling(c,index):
    """Align exactly matching pinyin sequences, including polyphones
    only when another, unchanged lexical character anchors the term."""
    a,b=c.source,c.target
    old=index.read(a)
    new=index.read(b)
    seen={}
    for i in range(len(a)-1):
        for j in range(len(b)-1):
            if old[i:i+2]!=new[j:j+2] or not all(old[i:i+2]):continue
            if i and j and old[i-1]==new[j-1] and a[i-1]==b[j-1] and a[i-1] not in BADTOK:continue
            k=2
            while k<7 and i+k<len(a) and j+k<len(b) and old[i+k] and old[i+k]==new[j+k]:
                k+=1
            while k>2 and a[i+k-1]==b[j+k-1] and a[i+k-1] in BADTOK:
                k-=1
            long,short=a[i:i+k],b[j:j+k]
            if long==short or old[i:i+k]!=new[j:j+k]:continue
            diff=[u for u in range(k)if long[u]!=short[u]]
            if (len(diff)>2 or diff[-1]-diff[0]>1 or c.seq.count(long)!=1 or c.seq.count(short)!=1):
                continue
            v=Link(i,j,long,short,diff[0],diff[-1]+1)
            z=c.assemble(v)
            if z not in seen or len(v.short)>len(seen[z].short):
                seen[z]=v
    return list(seen.values())


def spell_support(editor,c,q):
    model=editor.semantic.load()
    probes=[]
    for k in range(q.at,q.end):
        old,new=q.short[k],q.long[k]
        for sentence,i in ((c.source,q.a+k),(c.target,q.i+k),(c.seq,c.b+q.i+k)):
            if old not in model.vocab or new not in model.vocab:
                return
            ids=model.encode(sentence)
            ids[i+1]=4
            probes.append((ids,i,model.vocab[old],model.vocab[new]))
    rows=model.predict([v[0]for v in probes])
    score=[]
    for z,(_,i,old,new)in enumerate(probes):
        row=rows[z,i].astype(np.float64)
        gain=float(row[new]-row[old])
        logp=float(row[new]-np.logaddexp.reduce(row))
        score.extend((gain,logp))
    return score


def gap_support(editor,c,q):
    best=None
    for hit in refer19.proposals(c.seq,editor.score('context',c.seq),editor.index,c.shift):
        if hit.mode!=1:
            continue
        i,j=hit.recipient
        a,b=hit.donor
        if (c.a<=a<b<=c.a+len(c.source) and c.b<=i<j<=c.b+len(c.target)
            and c.seq[c.shift:i]+c.seq[a:b]+c.seq[j:]==c.assemble(q)):
            best=hit
            break
    scores=words.local_score(editor,c.target,q.i+q.at,q.missing)
    if scores:
        return (float(best.confidence) if best else 0.,float(best.boundary) if best else -20.,*scores)

# Complete stand-alone heads can be ordinary category labels. The automatic
# route only accepts a broken bound morpheme. Generic descriptions, colours,
# geographic names, owners and quoted labels remain literal in both modes.
CATEGORY=re.compile(r'^(?:任何|家用|商用|多用|通用|私用|一般|普通|常见|一般|居民|全体|小型|中型|大型|大型号|'
                    r'外国|进口|国产|外贸|高档|低档|手工|自制|便宜|昂贵|标准|优惠|小号|大号|短款|长款|儿童|成人|老年|'
                    r'全国|国家|少儿|青年|老年人|青少年|电子|手动|电动|自动|新款|塑料|木质|折叠|机械|原木|冷冻|'
                    r'古代|现代|中式|台式|专业|玻璃|普通|[黑白橙黄青粉红绿蓝金银棕紫灰]色)')
TAIL_SUSPECT=re.compile(r'[谁你他她它我有不的是了得地去还连和也要买找看听用来才的话过吗呃着啊哦说叫先能已应该请在都]' )
EDGE_FORM=re.compile(r'^(?:有[好很便]|有没有便宜|有几|款式|多大|有多少|是[我他她老旧]|一般|我[的去]|也要|什么|还有别|可以选|'
                     r'另|又|都|每|要买|要挑|还有新|就是|那个|这[个款类]|怎么选|当地|这个词|能[选买]|自己|是[否旧]|'
                     r'怎么[卖挑写]|算哪|指什么|上面有|也[在去有]|在[前后]|叫|是指|太贵|好不好|多少钱|好用吗|多少钱|是[哪谁])')
FRACTURE=re.compile(r'(?:器|仪|计|机|件|程|南|辑|录|备|表|册|图|案|资|料|略|单|装|术|具|盘|测|纸|本|链|讯|码|器材|指南|系统|手册|工具|设备|软件|说明|程序|模组|模块)$')
DEVICE_END=re.compile(r'(?:器|仪|机|计|备|南|程|册|辑|测|案)$')
WEAK_HEAD=re.compile(r'(?:场|馆|室|厂|所|亭|站|门|中心|学校|广场|医院|餐厅|街|巷|城|园|楼|厅|社|部|车|家|队|组|'
                     r'门店|书店|号|站点|人|元|班|课|节|学院|公寓|酒店|食堂|饮料|食品|饭|菜|茶|水|油|纸|书|笔|粉|台|包|服|桌|椅|糖|套|锅|卡|库|壶|灯|床|营|店|桥|区|点|间|鞋|箱|柜|子|床|杯|盒|袋|碗|桶|证)$')
SURFACE=re.compile(r'之一|哪家|某种|有的|不是|哪个|几种|另买|用另外|怎么读|怎么叫|简写|其他|品名|一阵|变成|现有|统称|对比|我说的|后一|新旧|奇怪|原句|语法|别扩|不扩|别补|不补|故意|字样|说法|门口|年鉴|出版|以前|实际写|试读|多个|原词|抬头|上次|类型|一般|大众|照原|照着|这句话|标牌|字面|品种|系列|有几|上[一回次]|去年|以前|都叫|多少种|剩下|[新旧]版|新老|区别')
SYLLABLE_PROTECT=set('谁哪我咱他它她这那里你须不无莫没非千万钱元买卖停开可否行前后上下左右东西南北离还得地了的要且过用与给去问借还和分改才每另让怕只等想别把又并都否做求得的着说叫')
ENTITY=re.compile(r'([老小阿]?[一-鿿]{1,3})(?:女士|先生|同学|老师|小姐|主任|经理|叫|说|问|独自|去|打算|周[一二三四五六日]|今天|明天|昨天|报了|负责|选择|带着|需要|通知|回来|想去|安排|交了|到了|来[了过]|在[哪家]|没来|的[家们])')


def fixed_context(c,text,history):
    import contrast19
    return (protected(c,text,history) or linkednames19.independent(text,history)
            or contrast19.distinct(text,history) or SURFACE.search(c.seq)
            or re.search(r'记录下来|另外的|我说过|[一二两三]家|老师说|读给|大写|照常|还有一|说的是|分开记|刚说|证人|口头|念出|签[字名]|称作|又叫|简短|人名|听错|长得像|照录|旧的|新的那|对面|两[份件种处套位名]|的名字|同一个字',c.seq))


def fits_gap(editor,c,q,suggest):
    """No competing short label, no imported predicate or location."""
    idx=editor.index
    prefix=q.short[:q.at]
    suffix=q.short[q.at:]
    following=c.target[q.i+len(q.short):]
    seq=c.seq
    if (not following or len(following)<2 or c.source.count(prefix)!=1 or seq.count(prefix)!=2
            or seq.count(q.missing)!=1 or any(p.search(seq) for p in (linkednames19.GENERAL,STAKE))
            or linkednames19.possible_name(q.short) or linkednames19.possible_name(q.long)
            or re.search('个人|品类|类别|旧文件|什么材质|司机|柜子|外面|刚好|相同|常用|房间|几类|哪里卖|便宜|颜色|收门票|一起去|第二天|哪一种|新买|租车|房价|报名费',seq)
            or any(p.search(q.long) for p in (UNFIT,NUMBER,ROLE,DANGER,TAIL_SUSPECT))
            or re.fullmatch('室[内外]机|家用机|[台桌]式机|主机|公共设施|车载设备|无线设备|无线耳机|手工艺|通用设备',q.short)
            or CATEGORY.match(q.short) or EDGE_FORM.search(following) or WEAK_HEAD.search(q.short)
            or idx.words.get(q.short,0)>0 or words.joined(idx,q.short,q.at)>0
            or len(q.long)<5 or len(q.short)<3 or q.at>6 or len(suffix)>4
            or q.short[-1] in BADTOK or not re.fullmatch('[一-鿿]+',q.missing)):
        return False
    if not suggest and (not DEVICE_END.search(q.short) or len(suffix)!=1 or len(q.short)>5):
        return False
    if q.i and not re.search('这|那',c.target[:q.i]):
        return False
    if re.search('和|与|及|也是|之一|另有',c.source) or re.match(r'[的了和把有说在才及是都叫我想去这那他买给]',q.long):
        return False
    if len(suffix)==1 and not FRACTURE.search(q.short) and not re.search('帘|架|膜|池|罩|镜|链|板|座|轮|扇|轨|键|线|赛|网|帽|艇|伞|斗|缆|杆|夹|套|镜|团|格|盒|台|画|刷|圈|屏|板|架|带|车|轮|夹|套|件|膜$',suffix):
        return False
    if not FRACTURE.search(q.short) and len(suffix)>1 and idx.words.get(prefix,0)>=5 and idx.words.get(suffix,0)>=5:
        return False
    # A qualifying phrase following the donor must have ended. The
    # heading within a person's longer title is not itself the source.
    rest=c.source[q.a+len(q.long):]
    if rest and not re.match(r'(?:不|是|还|找|挺|快|很|能|好|就|真|刚|可|有|在|都|已经|新|坏|少|没|太|够|快|给|丢|关|开|用|的|怎么|正|上|哪|我|需要|一直|今天|订|现在|开始|了|呢|要|看|又|属于|从|比较|做|里|得|下)',rest):
        return False
    if not suggest and words.joined(idx,q.long,q.end)<3:
        return False
    return True


def accept_gap(editor,c,q,scores,offer):
    if not scores:
        return False
    conf,boundary,left,right,new_left,new_right=scores
    if conf<.998 or boundary<-.25 or min(left,right)>-4:
        return False
    gain_left,gain_right=new_left-left,new_right-right
    lift=gain_left+gain_right
    across=words.joined(editor.index,q.long,q.end)
    if offer:
        return (lift>=5.8 and min(gain_left,gain_right)>=-.3 and min(new_left,new_right)>=-4
                and (across>=4 or (lift>=8 and min(left,right)<-7)))
    return (conf>=.9995 and boundary>=-.09 and min(gain_left,gain_right)>=2.3
            and lift>=9 and min(new_left,new_right)>=-2.2 and max(left,right)<=-3.7
            and across>=3 and not re.search(r'同类|也在|谁的|新旧|新装|代替|号|型|品牌|店名|单位|名叫|姓|机房',c.seq))


def fits_spelling(editor,c,q):
    import meaning19
    n=len(q.long)
    place=linkednames19.possible_name
    if (n!=len(q.short) or q.end-q.at!=1 or n<2 or n>6 or len(c.seq)>78
            or place(q.long) or place(q.short)
            or any(p.search(q.long+q.short)for p in (DANGER,NUMBER,ROLE,UNFIT)) or NUMBER.search(c.target)
            or re.search('技术|科技|执照|居住证|开会|出生|法院|单位|基金|投资|号码|账号|证号|证据|审批|不行|药|糊涂|一词|读法|站名|剧本|反复|全称|全名|核对|注意|同事|区域|称为|小孩|地名|人名|地区|代称|[邻隔]居|原版|商铺|近义|有别|门头|写的字|公司|集团|分校|老师|署名|车牌|牌照|外号|村|县|街|巷|公园|门口|账号|姓名|密码|医生|证实',c.seq)):
        return False
    position=q.i+q.at
    letter=q.short[q.at]
    new=q.long[q.at]
    t=c.target
    if (new in SYLLABLE_PROTECT or letter in SYLLABLE_PROTECT
            or c.seq.count(q.short)!=1 or c.seq.count(q.long)!=1 or letter+new in c.seq
            or editor.index.distance(letter,new)!=0
            or not q.a and not q.i and (n<=3 or '的' in q.short)
            or meaning19.personal(t,position,position+1)
            or meaning19.personal(c.source,q.a+q.at,q.a+q.at+1)
            or re.search('的|是[一-鿿].{0,2}的|小[一-鿿]|[老阿][一-鿿]',q.long+q.short)
            or ENTITY.match(t) and position<3 or ENTITY.match(c.source)and q.a+q.at<3
            or re.search('[姓叫名小老阿]$',c.source[:q.a]) or re.search('[姓叫名小老阿]$',t[:q.i])):
        return False
    if (lexical19.frequency(editor,t,position)>0 or editor.index.words.get(q.short,0)
            or len(q.short)<3 and not any(x not in BADTOK for x in q.long[:q.at]+q.long[q.at+1:])
            or re.search('[的了我呢你他她它谁哪里]$',q.long) or q.long[0] in BADTOK):
        return False
    if n==2 and q.a+2!=len(c.source) and q.i and t[q.i-1]not in '这那的把给试副双件匙张碗盘点杯块做份前后吃喝':
        return False
    return True


def accept_spelling(editor,c,q,scores):
    if not scores or len(scores)!=6:
        return False
    a,src,b,local,d,both=scores
    if min(a,b)<4.4 or d<10.5 or local<-4 or src<-8 or both<-.32:
        return False
    freq=lexical19.frequency(editor,q.long,q.at)
    if freq<4 and (min(a,b)<9 or d<15 or min(src,local)<-8 or local<-2.5 or both<-.12):
        return False
    if len(q.short)==2 and (min(a,b)<9.5 or d<12 or local<-1.4 or src<-7.5):
        return False
    if len(q.short)==3 and min(a,b)<6 and (src<-6 or both<-.1 or b<8 or d<14):
        return False
    if q.short[q.at] in '是自' and (q.at==0 or min(a,b)<8 or min(src,local)<-1):
        return False
    return True


def resolve(editor,text,history,terms,result):
    value,trace=result
    if expands_term(text,value,terms) and not any(v and "fallback" in k.lower() for k,v in trace.items()):
        return text,dict(keepTerm=1)
    if disconnect(text,history):
        return (text,dict(keepHistory=1)) if value!=text and not any(
            v and 'fallback' in k.lower() for k,v in trace.items()) else result
    if (value!=text or not isinstance(text,str) or not hasattr(editor,'heads') or not hasattr(editor,'index')
            or terms or 'context' not in editor.heads.text
            or any(v and 'fallback' in k.lower() for k,v in trace.items())
            or any(trace.get(k) for k in (*linkednames19.FENCE,'keepDistinct','keepIdentity','keepAddress',
                'keepProperName','keepArguments','keepSpelling','keepOriginalSpan','keepHistory','keepPriorScope',
                'keepProper','keepRelation','keepTerm','verbatim'))):
        return result
    import copiedend19
    checked=copiedend19.check(editor,text,history,terms,automatic=True)
    if checked:return checked
    c=read(text,history,terms)
    if not c or fixed_context(c,text,history):
        return result
    gaps=clippings(c)
    edit=None
    if len(gaps)==1:
        v=gaps[0]
        if fits_gap(editor,c,v,False) and accept_gap(editor,c,v,gap_support(editor,c,v),False):
            edit=v
            flags=dict(textRestored=1,textMulti=1,referenceCopy=1,maskedSupport=1,
                       textCharacters=len(v.missing),contextMethod='supportedCompound')
    if not edit:
        fixes=spelling(c,editor.index)
        if len(fixes)!=1:
            return result
        v=fixes[0]
        if (gaps and any(q.i<=v.i+v.at<q.i+len(q.short) for q in gaps)
                or not fits_spelling(editor,c,v)
                or not accept_spelling(editor,c,v,spell_support(editor,c,v))):
            return result
        edit=v
        flags=dict(contextSpelling=1,independentMasks=1,confirmedReading=1)
    changed=c.assemble(edit)
    import polish19
    if (changed==text or not polish19.permit_identity(text,changed)
            or relations19.veto(text,changed,history) or polish19.competing(text,changed,history)):
        return result
    return respect19.check(editor,text,history,(changed,dict(flags,externalContext=int(bool(history)))))


def hint(editor,text,history,terms):
    c=read(text,history,terms)
    if (not c or not hasattr(editor,'heads')or 'context'not in editor.heads.text
            or fixed_context(c,text,history) or masked.SUGGEST_VETO.search(c.seq)
            or masked.NO_EDIT.search(c.seq) or masked.DISCONNECT.search(c.seq)):
        return
    matches=clippings(c)
    if len(matches)!=1:
        return
    v=matches[0]
    if not fits_gap(editor,c,v,True):
        return
    scores=gap_support(editor,c,v)
    if not accept_gap(editor,c,v,scores,True):
        return
    k=c.b+v.i-c.shift
    earlier=c.a+v.a
    prior=earlier<c.shift
    start=earlier if prior else earlier-c.shift
    donor=history if prior else text
    if text[k:k+len(v.short)]!=v.short or donor[start:start+len(v.long)]!=v.long:
        return
    from termreview19 import index
    return dict(shorter=v.short,longer=v.long,location=index(text,k),prior=prior,
                donor=index(donor,start),confidence=round(float(scores[0]),5))


