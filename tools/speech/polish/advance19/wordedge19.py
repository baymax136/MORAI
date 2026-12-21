"""Local checks on the two sides of an interrupted compound.

No string is guessed. A literal source span must already occur in the
request. Remove it from the language model input and ask whether both
sides of the break still support the longer form in isolation.
"""
import re

import guardrail19 as graph
import meaning19 as prior
import refer19
import relations19
import respect19
import textguard19 as guard
from phonetic13 import clean
from recovery17 import changed_region

AS_WRITTEN=re.compile(
    r'(?:货架|货品|价签|专用|分类|样品|物料|机器|外包装|型号|代号|识别|产品|商店|展柜|行李|运输|内部|原来|旧的?|新的?)'
    r'(?:标签|标牌|货签|字标|短名|简称|代称|刻字)|(?:文字|名字|名称|原字|字母|标记|铭文|简称|简写|代号|标签)(?:写的|照抄|抄下|不动|别改|不能改|不要改|保留)|'
    r'(?:不是一回事|跟它没关系|无关的东西|另起一行|只是个例子|只是代号|是(?:型号|代号|昵称|简写|缩写|标签|字样|货号|暗号|代称|代名词|另一个|名称|网名|编号))|'
    r'(?:铭牌|吊牌|标牌|招牌|工牌|名牌|校牌|标签|商标|标志|机身|包装|盒子|屏幕|设备|外壳|背板|徽章|显示屏|发票|收据|证书|证件|书脊|图纸|合同|资料|字幕|照片|二维码|说明书)'
    r'(?:上面|上边|上|里面|里|中)?(?:原本|已经|就是|特意|实际|只|就|明明|原先)?(?:刻|印|标|写|打|喷|显示|标注|印刷)(?:着|的|成|了|有|出|为|是|上)|'
    r'(?:所刻|所印|手写|印刷|印上|刻上|刻着|印着|刻下)(?:的)?(?:字样|文字|汉字|原字|名字|字|名称)|'
    r'(?:照抄|原样抄|不要补全|不许补全|别补全|不要扩写|不要展开|请勿补|按原稿|保持拼写|保留拼写|[两二三四五六]个字(?:照|不|别|保留|原样)|字样|三字代号|两字代号)|'
    r'(?:纸上|上面|原来|门口|门上|墙上|牌子|封面|手写|落款|名片|实际|本来|确实|故意|特意|原文|就是|原件|原图|印刷|上边)'
    r'(?:实际|确实|原本|就是|当时|上面|印刷|一直|实际是)?(?:写|印|贴|刻|标|题)(?:成|着|的是|的字|的名字|的原字|的名称|的|了)|'
    r'原字(?:保留|是|写|不要|照|不动|别|原样|[，。；！？,;!?]|$)|按原样|原封不动|原稿|照原文|笔误也|按原字|保留错字|按字面|招牌上|写法|故意这么|特意这么|特殊拼写')
ALTERNATE=re.compile(r'别的|另外|还要别|其他|有没有其他|还有.{0,3}(?:选择|方案|种类|款式|场次|版本)|两种|备选|哪一种|哪些|还有啥|选哪|'
                     r'另外的|同类|泛指|不特指|就说|不同|不同类|不一定|一般的|普通的|大类|有很多|并非|不一定是|都[能有叫算]|不限')
OPTIONAL=re.compile(r'智能|便携|升级|加厚|特制|自动|商用|家用|办公|快速|儿童|专业|迷你|新型|标准|高清|普通|多功能|定制|电子|数码|彩色|'
                    r'无线|有线|无绳|电动|手动|环保|高级|高端|双层|加长|折叠|原装|全新|品牌|专用|户外|数字|运动|实木|防水|进口|高效|增强')
LEAF=re.compile(r'(?:馆|站|点|营|班|会|社|店|团|厂|队|证|卡|章|课|表|单|图|片|机|盒|箱|包|厅|柜|局|门|品|套|车|园|院|所|楼|校|中心|'
                r'协会|公司|学校|部门|项目|材料|报告|文件|计划|资料|活动|课程|方案|证明|通知|会议|设备|大会|公园|大厦|产品|视频|工程)$')
CONFLICT=re.compile(
    r'地址|联系电话|医疗|药品|处方|审批|诊断|剂量|钱款|合同|指令|金额|账[单户号]|收款|联系人|收货|本人|同事|班主任|叫作|地名|'
    r'替换|叫做|不是|别把|不要|别改|同名|换成|发给|转告|不同|刚才说错|那家|老师|听成|刚说的是|不同的|到底是|两个|两件|一种|一个叫|'
    r'姓|名字|全名|简写|简称|别称|代称|省略|短称|两边|写错|原来叫|更名|以前叫|另外|说法|叫法|之前|原文|口误|'
    r'重读|不要|原话|强调|前者|后者|指定|同时|分别|好像|比起|还有一个|另外一个|新的话题|[0-9a-zA-Z@#%/《》“”「」『』:：\r\n]')
STOP=frozenset(guard.BLOCKS)-{'keepLexical','keepSpoken'}
RUN=re.compile(r'[一-鿿]{3,}')
NEXT=re.compile(r'(?:背后|边上|后面|里面|前面|能否|能不能|可以|有没有|怎么|在哪|是哪个|是哪一|要怎么|能(?:刷|开|用|接|交|带|装|放|拿|给|拍|打|转)|'
                r'坏了|坏掉|过期|没有|失效|出错|有问题|还能|还没|没了|不见了|不能用|要不要|多少钱|出了问题|出问题|还好|一直|报错|显示|还有货)')
# These classify the grammatical role, not the characters to insert.
OBJECT=re.compile(r'(?:机|器|仪|镜|计|盘|锁|柜|箱|灯|卡|贴|板|键|头|杆|码|锅|秤|票|罩|图|屏|盒|槽|台|章|线|模块|系统|设备|软件|程序|应用|插件|标签|接口|'
                  r'通知书|报告|手册|材料|表格|说明|记录|附件|清单|文档|产品|文件|证书|方案|证明|凭证|手表|手机|相机|门票|车票|凭条|协议)$')
INTERRUPTED=re.compile(r'[一-鿿]{2,6}(?:，?(?:嗯|呃|啊)|就是那个)')
SEP=re.compile(r'[。！？；;!?\n]')


def veto(editor,text,history,y):
    if AS_WRITTEN.search(history+'。'+text):return 'literalSpelling'
    x,z=clean(text),clean(y)
    if len(z)<=len(x):return
    a,b,c=changed_region(x,z)
    if a!=b or not 1<=c-a<=8:return
    word=z[a:c]
    pair=graph.links(text,history,a,b,word)
    if not pair:return
    s,src,i,l,r,_=pair
    if l<2 or not r:return
    left=s[i-l:i]
    right=s[i:i+r]
    abbr=left+right
    if (ALTERNATE.search(s+src) and LEAF.search(abbr) and
            (len(left)>2 or graph.prefix_evidence(editor.index,abbr,l)>=6)):
        return 'categoryReference'
    if r>=2 and OPTIONAL.fullmatch(word) and graph.prefix_evidence(editor.index,abbr,l)>=6:
        local=graph.local_score(editor,s,i,word)
        if local and min(local[:2])>-2.4 and guard.gain(local)<2.5:
            return 'completeShortForm'


def bilateral(editor,text,history,seq,start,runs):
    """A strict two-sided deletion. Both marks must be inside one token."""
    if 'context' not in editor.heads.text:return
    proposals=refer19.proposals(seq,editor.score('context',seq),editor.index,start)
    if not proposals:return
    hit=proposals[0]
    if hit.mode!=1 or hit.confidence<.999 or hit.boundary<-.95:return
    a,d=hit.donor
    b,c=hit.removed
    i,j=hit.recipient
    if (not (0<=a<=b-2 and 2<=c-b<=6 and c<d and start<=i<j<=len(seq) and 4<=j-i<=9)
            or not (d<i or j<a) or (a<start<d)):return
    if any(p.score>=hit.score-1.7 and (p.donor,p.recipient,p.removed)!=(hit.donor,hit.recipient,hit.removed)
           for p in proposals[1:]):return
    full,short,word=seq[a:d],seq[i:j],seq[b:c]
    if (seq[a:b]+seq[c:d]!=short or seq.count(full)!=1 or seq.count(short)!=1
            or not re.fullmatch('[一-鿿]+',full) or len(set(short))<3
            or guard.SAFETY.search(full) or guard.GRAMMAR.search(full) or graph.SITE.search(full)
            or prior.LABEL.search(full) or prior.PRONOUN.search(full) or graph.NAMES.search(full)):return
    src=next((m for m in runs if m.start()<=a<d<=m.end()),None)
    dst=next((m for m in runs if m.start()<=i<j<=m.end()),None)
    if not src or not dst or src is dst or graph.opposed(src[0],dst[0]):return
    k=b-a
    idx=editor.index
    if (graph.prefix_evidence(idx,short,k)>=5 or graph.suffix_evidence(idx,short,k)>=5 or graph.joined(idx,short,k)
            or graph.joined(idx,full,k)<7 or prior.personal(seq,b-1,b+1) or prior.personal(seq,i+k-1,i+k+1)):return
    val=graph.local_score(editor,dst[0],i+k-dst.start(),word)
    if (not val or min(val[:2])>-9 or val[0]>-7 or val[1]>-4.6 or min(val[2:])<-2.55
            or guard.gain(val)<18 or val[2]-val[0]<6 or val[3]-val[1]<4.3):return
    if graph.joined(idx,full,c-a)<6:
        right=graph.local_score(editor,full,c-a,'')
        if not right or min(right[:2])<-2.3 or min(val[:2])>-13:return
    return i+k-start,word,'bilateral'

def ending(editor,text,history,seq,start,runs):
    """Recover the end of a clipped noun, never an equally valid short noun."""
    idx=editor.index
    out=set()
    for dst in runs:
        if dst.start()<start:continue
        s=dst[0]
        for cut in range(3,min(len(s)-1,12)):
            if not NEXT.match(s[cut:]):continue
            anchor=s[cut-3:cut]
            if (seq.count(anchor)!=2 or len(set(anchor))<3 or guard.COMPLETE.search(anchor)
                    or guard.SAFETY.search(anchor) or guard.UNSAFE_LEAD.match(anchor)
                    or graph.prefix_evidence(idx,s,cut)>=4 or graph.joined(idx,s,cut)
                    or prior.personal(s,cut-1,cut) or len(set(anchor)-refer19.COMMON)<2):continue
            for source in runs:
                if dst is source or source.end()>dst.start() or anchor not in source[0]:continue
                before,_,part=source[0].partition(anchor)
                if (not 2<=len(part)<=5 or len(set(part))<2 or not OBJECT.search(part) or seq.count(part)!=1
                        or not before or part[0]==s[cut] or (cut>3 and before[-1]!=s[cut-4])
                        or guard.GRAMMAR.search(part) or guard.SAFETY.search(part) or guard.BOUNDARY.search(part)
                        or prior.PRONOUN.search(part) or graph.SITE.search(part) or graph.NAMES.search(part)
                        or graph.opposed(s,source[0]) or any(part.endswith(s[cut:cut+n]) for n in range(1,4))):continue
                overlap=graph.joined(idx,anchor+part,len(anchor))
                if overlap<5:continue
                val=graph.local_score(editor,s,cut,part)
                if (not val or val[0]>-7.5 or val[2]-val[0]<7 or val[3]-val[1]<-.2
                        or val[3]<-2.25 or val[2]<-2.45 or guard.gain(val)<10):continue
                if overlap<7 and (val[2]<-.5 or val[3]<-1 or val[1]>-3):continue
                test=graph.local_score(editor,anchor+part,len(anchor),'')
                if not test or min(test[:2])<-2.45:continue
                out.add((dst.start()+cut-start,part,'clippedNoun'))
    if len(out)==1:return next(iter(out))



# The full form may be the subject of the following clause or followed
# by a predicate at its first occurrence. A completion copies exactly
# through a noun boundary; it cannot import a following action.
BEFORE=re.compile(r'(?:拿|买|看|带|修|借|装|换|配|租|放|用|查|寄|领取|订购|选|领|请给我|取|发现|收|卖|准备|'
                  r'新装|安装|添|购|找|有|试|办|申请|登记|需要|维护|检查|打开|刷|按|点|试试|装的|安的|买的|租的|领的|定的|借的|拿的|选的|修的|换的|一[台只张支块件把部副本套个条盏套]|'
                  r'[台只张部块件把副套盏款]|这[个台款]|那[个台款]|讲的那个|问的是|你说的|那个|这个)(?:了|过|着)?$')
CLASSIFIED=re.compile(r'(?:买|找|装|借|有|租|换|拿|带|试|配|订|用|修|修好|收到|购进|领|拍)(?:了|过|着)?(?:一)?'
                      r'(?:台|只|块|部|件|套|把|副|盏|张|款)$')
PREDICATE=re.compile(
    r'^(?:在[哪什这那]|怎么|能不能|能否|有没有|正合适|正好|用起来|看起来|挺好|放在|好用|还有吗|还能|还可以|'
    r'可不可以|现在|坏了|还有库存|还有货|已经|需要|是[哪什这那]|可以|'
    r'(?:拍|打|印|照|看|测|用|装|听|录|修|收|扫|拿|做|查|传|存|显示|读|刷|写)(?:起来|上去|出来|好了|下来|完了|清楚|得很|得到))')
DEPEND=re.compile(r'^(?:在哪[里儿]?|能否|能不能|能[开拿刷装拍扫使用放带走领打]|可以|没[有电]|背后|里面|怎么|是[哪什]|'
                  r'是不是|要不要|上面|过期|多少钱|一般|还没|还有吗|好用|一直|有问题|坏了|出错|不能用|不好用|显示|报错|放在|需要)')
CUT_RISK=re.compile(r'术语|字形|原字|汉字|照片上|同名|编号|型号|三个字|这几个字|音译|读音|念法|就要这|是指|指的|'
                    r'叫什么|名字|是谁|打个比方|比如|总称|这个词|以下简称|并列|换了|原先|曾经|属于|自称|别人|另外一个|'
                    r'姓名|单位|编码|拍卖|合同|证件|签字|剂量|处方|药品|交易|款项|银行卡|支付|报价|指令|收款|转账|'
                    r'先别|不是|相反|第二|两种|还要[看买选]|你说|他说|她说|说得|有没有别的|所有的|一般指|同类')
DEVICE=re.compile(r'(?:镜|机|表|计|仪|秤|盘|卡|板|键|线|锁|锅|柜|屏|相框|器|插头|手柄|电池|支架|照明灯|扫描仪|打印机|票据夹|'
                  r'风扇|遥控器|座椅|播放器|眼镜|传感器|镜头|手册|设备|操作台|电源|插座|路由器|显示器|标签纸)$')


def eligible_suffix(anchor,part,boundary,remainder):
    """Some device names end in a multi-syllable head straddling the cut.

    Require a whole head, not just its last characters. A following
    two-syllable verb must in turn introduce a clear result complement.
    """
    if not DEVICE.search(part) and not (
            HEAD_WORD.search(anchor+part) and not HEAD_WORD.search(anchor)):
        return False
    if not remainder:return not boundary
    return bool(PREDICATE.match(remainder) or RESULT.match(remainder))


HEAD_WORD=re.compile(
    r'(?:计时器|充电器|接收器|收音机|读卡器|指示灯|摄像头|摄像机|耳塞套|数据线|录音笔|扩展坞|遥控器|播放器|'
    r'移动电源|储存卡|存储卡|硬盘盒|取暖器|订书机|加湿器|打气筒|电磁炉|望远镜|扫描仪|吹风机|散热片|显示屏|拍立得|取景器|温度计|手电筒)$')
RESULT=re.compile(
    r'^(?:打印|复印|扫描|传输|接收|播放|收听|录像|录音|使用|安装|充电|打开|折叠|收纳|携带|操作|测试|'
    r'拍摄|测量|显示|调节|检测|放大|观察|切换|连接|拆卸|清洗|清洁|复制|导入|导出)'
    r'(?:起来|出来|上去|好了|完了|得很|得到|效果|的时候|方便|很快|挺好|声音|非常|特别)')


def noun_candidates(editor,text,history,seq,start,runs):
    """Only a unique missing end on a broken common noun may survive."""
    if CUT_RISK.search(seq):return
    idx=editor.index
    for dst in runs:
        if dst.start()<start:continue
        s=dst[0]
        for cut in range(3,len(s)+1):
            prefix=s[:cut-3]
            boundary=cut==len(s)
            if boundary:
                if not (CLASSIFIED.search(prefix) and dst.end()<len(seq) and SEP.fullmatch(seq[dst.end()])):continue
            elif not DEPEND.match(s[cut:]) or prefix and not BEFORE.search(prefix):continue
            anchor=s[cut-3:cut]
            if (len(set(anchor))<3 or len(set(anchor)-refer19.COMMON)<2 or seq.count(anchor)!=2
                    or graph.prefix_evidence(idx,s,cut) or graph.joined(idx,s,cut)
                    or any(r.search(anchor) for r in (guard.SAFETY,guard.COMPLETE,guard.UNSAFE_LEAD,prior.PRONOUN,graph.SITE,graph.NAMES))
                    or prior.personal(s,cut-1,cut)):continue
            for src in runs:
                if src is dst or anchor not in src[0] or graph.opposed(s,src[0]):continue
                left,_,after=src[0].partition(anchor)
                if left and not BEFORE.search(left) or not after or len(after)<2:continue
                if not SEP.search(seq[min(src.end(),dst.end()):max(src.start(),dst.start())]):continue
                if boundary and (src.start()<=dst.end() or left):continue
                if not boundary and src.end()>dst.start():continue
                # Copy only a complete, attested end. Do not accept a
                # valid abbreviated form or a character shared across it.
                for n in range(2,min(5,len(after))+1):
                    part,remainder=after[:n],after[n:]
                    if (not eligible_suffix(anchor,part,boundary,remainder)
                            or boundary and (len(runs)!=2 or any(SEP.search(seq[p:q]) for p,q in ((0,dst.start()),(src.end(),len(seq)-1))))
                            or len(set(part))<2 or seq.count(part)!=1 or part[0:1]==s[cut:cut+1]
                            or not boundary and any(part.endswith(s[cut:cut+m]) for m in range(1,4))
                            or any(r.search(part) for r in (guard.SAFETY,guard.GRAMMAR,guard.BOUNDARY,
                                                           prior.PRONOUN,graph.SITE,graph.NAMES))):continue
                    term=anchor+part
                    support=graph.joined(idx,term,len(anchor))
                    inside=graph.joined(idx,term,len(anchor)+1)
                    if support<5 or support<7 and inside<5 and not boundary:continue
                    noun=graph.local_score(editor,term,len(anchor),'')
                    if not noun or min(noun[:2])<-4 or support<7 and min(noun[:2])<-1.15:continue
                    if boundary:
                        val=graph.local_score(editor,s+'。',cut,part)
                        if (not val or val[0]>-8 or val[2]<-1.1 or val[2]-val[0]<7
                                or min(noun[:2])<-1.2 or val[3]-val[1]<-2):continue
                        if support<6 and (inside<5 or min(noun[:2])<-.35 or val[2]<-.42
                                          or max(val[:2])>-9 or guard.gain(val)<16):continue
                    else:
                        val=graph.local_score(editor,s,cut,part)
                        if (not val or val[0]>-7 or min(val[:2])>-7.5 or min(val[2:])<-2.6
                                or val[2]-val[0]<6.5 or val[3]-val[1]<-.25 or guard.gain(val)<9.5):continue
                        if min(noun[:2])<-2 and (support<7 or inside<5 or val[0]>-10.5):continue
                    yield dst.start()+cut-start,part,'completeDevice'


def qualified_ending(editor,text,history,seq,start,runs):
    found=set(noun_candidates(editor,text,history,seq,start,runs))
    if len(found)==1:return next(iter(found))



# A change of topic is still a hard boundary. "换一个" inside
# the first mention of a device describes its replacement only.
REPLACE=re.compile(r'换一(?:台|个|块|只|张|部|把|套|件)(?P<full>[一-鿿]{5,8})[。！？!?]')
WHERE=re.compile(r'(?:这份|那份|这张|那张)(?P<document>[一-鿿]{4,9}(?:申请|证明|材料|凭证|表格|清单|报告|回执))交到(?:哪里|哪儿|什么地方)[?？]$')


def subject_only(seq):
    if not guard.DISCONNECT.search(seq):return True
    if guard.DISCONNECT.findall(seq)!=['换一']:return False
    m=REPLACE.search(seq)
    return bool(m and DEVICE.search(m['full']) and not SEP.search(seq[:m.start()]) and
                seq[m.end():].startswith(m['full'][:3]) and seq.count(m['full'][:3])==2 and
                not re.search('换[个批种]|话题|旧|新款|其他|另|别的|新的|两|不同|同时|还要|分别|另外|原来|刚才|前面',seq))


def scoped(editor,text,history,trace):
    flags={k:v for k,v in trace.items() if k not in ('keepLexical','keepSpoken')}
    if guard.allowed(editor,text,history,flags):return True
    # An interrogative with no destination carries no recipient. All
    # other filters must still pass on both mentions. The full copy
    # must come from the unbroken document name in the question.
    m=WHERE.search(text)
    if not m or history or len(text)>54 or not text[:m.start()].endswith('。'):return False
    if (not re.match(r'^(?:我|我们|他|她)?(?:才|刚刚|刚|准备|昨天|今天)?(?:填|写|弄|打印|复印|取|领|办|拿|交|做|收到|看|提交|修改|拿到|办好)',text)
            or re.search('人名|姓名|地址|收件|交给|寄|谁|哪位|给他|收费|费用|支付|密码|合同|转账|联系人|账户|专名|名字|金额|[：:“”]',text)
            or text[:m.start()].count(m['document'][:3])!=1):return False
    return guard.allowed(editor,text[:m.end('document')]+'？','',flags)

def review(editor,text,history,result):
    y,trace=result
    if (not isinstance(y,str) or not isinstance(text,str) or not isinstance(history,str)
            or len(text)>480 or len(history)>384 or not text or not hasattr(editor,'heads')
            or any(v and 'fallback' in k.lower() for k,v in trace.items())):
        return result
    if text!=y:
        refusal=veto(editor,text,history,y)
        return (text,{refusal:1}) if refusal else result
    seq=history+('。' if history and not SEP.fullmatch(history[-1]) else '')+text
    if (not 10<=len(seq)<=94 or not SEP.search(seq[:-1]) or not re.fullmatch('[一-鿿，,。！？；;!? ]+',seq)
            or any(trace.get(k)for k in STOP) or trace.get('keepOriginalSpan') or INTERRUPTED.search(seq)
            or any(p.search(seq) for p in (AS_WRITTEN,CONFLICT,ALTERNATE,prior.LABEL,prior.SCOPE,
                                          guard.NO_EDIT,guard.TOPIC,guard.RESTRICT)) or not subject_only(seq)):return result
    runs=list(RUN.finditer(seq))
    if not 2<=len(runs)<=4:return result
    start=len(seq)-len(text)
    if not any(u is not v and v.start()>=start and any(u[0][i:i+2] in v[0] for i in range(len(u[0])-1))
               for u in runs for v in runs):return result
    if not scoped(editor,text,history,trace):return result
    device_only=bool(guard.DISCONNECT.search(seq))
    choice=None if device_only else bilateral(editor,text,history,seq,start,runs)
    if choice is None and not device_only and not WHERE.search(seq) and not (trace.get('keepLexical') or trace.get('keepSpoken')):
        choice=ending(editor,text,history,seq,start,runs)
    if choice is None and not WHERE.search(seq) and not trace.get('keepLexical'):
        choice=qualified_ending(editor,text,history,seq,start,runs)
    if not choice:return result
    i,word,method=choice
    import polish19
    candidate=text[:i]+word+text[i:]
    question=WHERE.search(text)
    if question and (method!='bilateral' or i>=question.start() or question['document'] not in candidate[:question.start()+len(word)]):return result
    if (relations19.veto(text,candidate,history) or polish19.competing(text,candidate,history)
            or not polish19.permit_identity(text,candidate) or veto(editor,text,history,candidate)):return result
    flags=dict(textRestored=1,textMulti=1,textCharacters=len(word),referenceCopy=1,
               maskedSupport=1,externalContext=int(bool(history)),contextMethod=method)
    return respect19.check(editor,text,history,(candidate,flags))

