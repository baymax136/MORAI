"""Conservative deletion under a token-level spoken disfluency plan.

Operations are computed on original indices. Never delete the final copy,
the end of a question, an independent 嗯 or a number. Use only in the
optional readable preview. An edit which cannot be undone exactly is void.
"""
import re
from turnspan19 import OUT,CUE,NEW

SOUND=re.compile('发音|声响|主角|哼|拖长|嗓子|打嗝|呃逆|[打止作]呃|气声|发声|嗯字|呃字|拟音|象声|一个呃|口吃|还原|停住|保留|念道|刚才说|着说|不动|故意|模仿|还没说完|语速|打断|嘴里|口中|接话|听见|重复|出声|喊话|像这样|语气|练习|哎呀|模样|举例|称为|原来那|算数|没想好|同一个人|录下来|照实|接着说|声音')
LEFT_REPLY=re.compile(r'(?:[问答喊叫听唱念读喂嗨嗯哎啊呵么呢吧嘛哦呀]|好不好|行不行|收到没|能不能|有没有|可以不|对不对|是不是|应声|问过|说了|念完|讲过|回答|谁说|一声|答道|有人说|笑着说|表示|哼一|说话|开口|想了想)$')
RIGHT_REPLY=re.compile(r'^(?:[吗吧呀哦哎嗯啊呃哼嗝]|了[一两几下]|着[说喊]|[行好对是][，。的吧]|有点像|的[一两]|那你|听着|明白|行了|可以了|好吧|好的|没错|说完|是的|同意|知道了|对的|是这样|不用了|你说|我知道|我明白|收到|谢谢|对不起)')
FRAMED=re.compile('告诉|说明|对他|对你|对我|她讲|他讲|我问|她问|你问|问我|老师说|有人说|对方说|我答|他说|她说|我说|你说|原先说|大家说|沉默|反驳|摘录|学人家|举个例|一字|台词|带着说|信上说|录音|字幕|口述|断句|照[抄念搬读]|原样|[页章]写|简写|标点')
LINK=re.compile(r'(?:过去|今天|当时|昨天|这里|这边|公司|学校|那个|这个|这些|那些|目前|现在|最近|以后|家里|现场|咱们|他们|我们|国内|国外|北京|附近|之前|前面|后面|整个|当初|一开始|组里|社区|工作|准备|各个|每个|所有|同学|老师)')
BREAK=re.compile(r'[，,。！!]')
MEANING=re.compile('强调|很很|太太|真的|完全|绝对|重复|连着|一遍|第二遍|故意|的确|特别特别|再说一次|反复|逐[句字]|不能|没有没有|要不要|没没|不不')
SUBJECT=re.compile(r'(?:我们|咱们|大家|你们|他们|她们|我|你|他|她|它|您)')
CLAUSE=re.compile(r'^(?:我|我们|大家|你们|自己|咱们|他们|她们)(?:现在|感觉|认为|可能|正在|应该|如果|已经|之前|的|准备|有|觉得|希望|希望能|想要|想问|想说|想|还要|需要|打算|都是|就是|会|先|也|可以)$')
LINKS=re.compile(r'^(?:现在|对于|主要是|因为|所以|其实|也就是|关于|这里面|然后|接下来|然后呢|当时|刚才|首先|另外|第一点就是|还有就是|就是说|也就是说|这个问题|这个事情|这种情况|这个时候|在这里|在这个|还有一个|那么|这次|那时候|到时候|比方说|换句话说|反正)$')
PROGRESS=re.compile(r'(?:[我你他她您]们?|大家|咱们|这边|有的人|这里|还是|本身|其实|的确|就是|甚至|都有|还有|不仅|也|不但|还是|他们那边|一般|可能|家里|有时|这种情况|平时|目前|本来|现在|当时|经常|应该|大部分人|店里|那么|附近|至于|以后|一般来说|后来|之前|需要|刚才|同学|情况|这次)$')
PARTIAL=re.compile(r'^(?:我[们觉认]|你[们觉]|他[们觉]|咱们|大家|因为|所以|然后|这种|这个|那种|如果|准备|可以|但是|目前|他们的|我们在|我们的|我认为|我觉得|咱们的|比如说|个人认为|我感觉|这次|咱们这|我的意思是|就是说|还是|那就是|当时)$')


def filler(x,i,j,flow):
    if x[i:j] not in ('呃','呃呃'):return
    pre=x[:i]
    lead=pre.rstrip('，,')
    if (pre.endswith(('，,',',，','、','！','!','；',';','嗯','呃')) or
            LEFT_REPLY.search(lead) or re.search('(?:说|讲|听|问|回答|有一个|就是一个|发了一个|发出|一声)$',lead)
            and not lead.endswith(('比如说','就是说','一般来说'))):return
    end=j+int(x[j:j+1]in ('，',','))
    right=x[end:]
    if not re.match('[一-鿿]{2}',right) or RIGHT_REPLY.match(right):return
    if not pre:return end
    if not lead or pre.endswith('。') or len(lead)<2:
        if len(pre)==1 and pre in '在从对按' and LINK.match(right):return end
        if not pre.endswith('。') or len(pre)<5:return
        last=pre[:-1]
        if re.search('说|问|你|您|嘛|听|喊|吧|行不行|吗|呢|怎么|没|答|讲|谁',last[-8:]):return
        return end
    if re.search('[嗯呃]',x[max(0,i-2):i]+right[:2]):return
    # A clause-level hesitation is bounded by punctuation on both sides.
    if pre.endswith(('，',',')):
        if j==end and not flow.FILLER_LEFT.search(lead):return
        if re.search('[你您]|怎么|什么|能否|是否|好不好|是不是|怎么样|对不对',lead[-6:]):return
        return end
    if (flow.FILLER_LEFT.search(lead) or lead.endswith(('和','在','由','以及','然后','作为','从','的','对','方面','刚刚','有一个','也是','是','所以','目前','对这个','这一块','还是','包括','正在','进行','尽量','大家','就是'))):
        return end


# Adjacent restart before a function word or visible predicate.
# A bare repeated content verb may be intentional (研究研究).
HEAD=re.compile(r'(?:^|[，,。]|[我你他她您]们?|咱们|大家|我觉得|可能|当时|其实|现在|这边|然后|一些|他们都|我就|就|比方说|之前|好像|后来|明天|先前|目前|之后|所以说|往往|还有|已经|接下来)$')
DEPENDENT=re.compile(r'^(?:把|去|拿|发|来|写|让|讨论|商量|安排|确认|了解|处理|帮|查|看|汇报|考虑|找|给|问|说|讲|听|算|从|试|做|介绍|考虑|检查|分析|解决|发现|进行|学习|整理|准备)')
UNFINISHED=re.compile(r'^(?:这(?:个|边|次|些|种|样)|咱们|因为|所以|如果|但是|应该|自己|可能|准备|进行|参加|需要|组织|已经|安排|比较|帮助|还有|必须|就是说|目前|关于|对于|其实|一般|现在|基本上|按照|从而|认为|开始)')


def continuation(a,left,right):
    if (not HEAD.search(left) or not re.match('[一-鿿]{3,}',right) or
            re.search('(?:请|叫|等|跟|给|看|问|找|借|有|属于|轮到|那个|喊|通知|介绍|说|听|想|帮|见|告诉|联系|他叫|让|希望|欢迎|换|派|由|喜欢|安排|是|学|对|提起|感谢|爱|说给|之前见到)$',left.rstrip('，,'))):return
    if a in ('正在','已经','应该','可以','现在','同时','这次','目前','以后','接下来'):
        if not re.match('都|只|本身|才|就是|是|很好|也|再|得|一定|要|肯定|不|没',right[len(a):]):return True
    if len(a)!=1:return
    if a in ('就','先','再') and left and DEPENDENT.match(right[1:]):return True
    if ((left or a in '这因所') and UNFINISHED.match(right)
            and not re.search('学校|生生|这个这个|再三|先先后后|就就业|就就读|从从容容',right[:6])):return True


def echo(x,i,j,end,flow,*,certain=False):
    a=x[i:j]
    pause=x[j:end]
    left=x[:i]
    tail=x[end:]
    if (not 1<=len(a)<=7 or not re.fullmatch('[一-鿿]+',a) or
            not re.fullmatch(r'(?:[，,]|[，,]呃[，,])?',pause) or
            not tail.startswith(a) or len(tail)<len(a)+3 or MEANING.search(x)):return
    rest=tail[len(a):]
    if (not re.match(r'[一-鿿]{2,}',rest) or re.match(r'呢|吗|的[，。]|吧|呀|啊|就[是有]|才[对行]|是[不的]|就是|好|没|也许|真|还没|特别|[和与跟]|需要强调',rest)
            or re.search('[嗯呃]|[不没别勿一二两三四五六七八九十]',a)
            or left.endswith(a) or rest.startswith(a) or x.count(a)>2):return
    if LEFT_REPLY.search(left.rstrip('，,')) or RIGHT_REPLY.match(rest):return
    if certain and not pause and continuation(a,left,tail):return end
    if len(a)>=2:
        if not (CLAUSE.fullmatch(a) or LINKS.fullmatch(a) or PARTIAL.fullmatch(a)):return
        if left and not (left.endswith(('，',',','。')) or flow.SUBJECT.search(left)):return
        if left and re.search(r'给|找|问|说|听|见|陪|看|等|叫|喊|想念|帮|要|让|拿|碰到|告诉|采访|送|追|交|轮到|是|想|谈|说过|我|你|他|她|们',left.rstrip('，,')[-3:]):return
        if not pause and len(a)>4:return
        if re.match('特别|的确|着|不|没|一样|都要|一定|也[没不]|算了|要是|或者|就是',rest):return
        return end
    if pause or len(left)<2:return
    if a=='有' and re.match('(?:一些|不少|很多|更多|好多|许多|其他|不同|比较|新的|一点|一定的|一部分|一两个|几个|几个|一[份种个些])',rest):
        if not PROGRESS.search(left) or left.endswith(('都有','还有','拥有','原有','也有')):return
        return end
    if a=='也' and PROGRESS.search(left) and re.match('要|可以|应该|不能|正在|准备|开始|还有|经常|没有|需要|必须|有个|已经|算是',rest):
        return end


def select(x,plan,flow):
    if (plan.mode not in (1,2,3,4) or len(plan.tags)!=len(x) or plan.score<.94
            or SOUND.search(x) or FRAMED.search(x) or re.search('[？?]|[。！？!]嗯|嗯哼',x)):return
    hits=[]
    for m,(kind,i,j) in enumerate(plan.groups):
        if kind!=OUT or j>=len(x)-1:continue
        end=j
        if plan.tags[j]==CUE:end=plan.groups[m+1][2]
        if end>=len(x)-1 or plan.tags[end]!=NEW:continue
        if min(plan.confidence[i:j])<.925 or plan.confidence[end]<.78:continue
        if plan.mode==2:
            cut=filler(x,i,j,flow)
        else:
            cut=echo(x,i,j,end,flow,certain=plan.score>=.966 and min(plan.confidence[i:end+1])>=.935)
        if not cut or end!=cut or (hits and i-hits[-1][1]<2):continue
        hits.append((i,cut))
    if not 1<=len(hits)<=4:return
    y=x
    for a,b in reversed(hits):y=y[:a]+y[b:]
    if (len(y)<7 or len(y)<.70*len(x) or y.count('嗯')!=x.count('嗯') or
            re.search(r'[，,][，,。！？]|^[，,。！？]',y)):return
    check=y
    for a,b in hits:check=check[:a]+x[a:b]+check[a:]
    if check!=x:return
    return y,(len(hits),0) if plan.mode==2 else (0,len(hits))


# No free-standing utterance can be removed by this pass. A stranded
# governing phrase has to be repeated immediately before its complement.
EDGE=re.compile(r'^(?:每位|每个|每组|各个|各位|每天|每次|每周|每年|每月)$')
ADJOIN=re.compile(r'^(?:转成|分成|算成|做成|换算成|整理成|写成|汇总成|组成|理解成|当成|分为|作为|称为|来源于|来自于|基于|主要是指|包括了|取决于|按照|通过这个|按照这个|包括这个|围绕这个|根据这个|讨论的是|我想的是|希望的是|想要的是|考虑的是|关于这个|比方说这个|我想把|我们要把|大家都要把|需要把|希望把|首先把|就是把|给我们的|这时候的|即将到来的|原来的那个|希望大家在|参与到|发生在|出现在|大部分的|绝大部分的|更加地?|更加的|尽量地|进一步的|相对来讲的|比较大的|尤其是在|尤其是这个|主要还是以)$')
RESULT=re.compile(r'^(?:[一两几这那][个种套行张类项条支批份方面台套名部分群队件]|很多|大量|不同|比较|一些|不少|新的|有关|相应|更多|大家|很多的|一个个)')
COMPLETE=re.compile(r'^(?:先先后后|再再见|[以](?:色列|后|前|为|来|及|往|下|上|外|至|便|此|内|至于|后者)|在场|在校|有[利关用趣钱机]|就是|就业|就读|就学|就职|就医|今今天|只能|开始开始)')
BROKEN=re.compile(r'^(?:帮助|创造|创业|组织|参与|提升|推动|安排|提高|开展|监督|注意|总结|负责|推广|培训|指导|解决|申请|介绍|执行|这样|这块|这方面|这些|这种|这次|这么|自己|咱们|我们|他们|你们|需要|觉得|现在|应该|认为|所在|主要|所以|确认|提供|相关|准备|已经|实现|考虑|达到|重视|坚持|保证|继续|建议|发展|正式|进行|加强|为了|对于|其实|关于|能够|计划|这个时候|当时|可能|基本上|一般来说|因为|比较|按照|学习|如果|需要|希望|具体|负责|特别是|重点|方式|基本的|我们的)')
LOCAL_HEAD=re.compile(r'(?:^|[，,。]|[我你他她您]们?|大家|咱们|各位|公司|今天|明天|当时|后来|接下来|现在|目前|当初|就|也|就是|还是|已经|应该|建议|让我们|然后|所以|从来|刚才|这个时候|开始|有的|需要|可以|尤其是|的话|自己|决定|一起|之前|以后|之后|都会|都是|实际是|基本上|才能|主要是|通常|一下子|负责|我们要|我们会|其实是|他们要|他们会|大家都|必须要|觉得|应该要|的|我们还是|大家先|大家要|这里|这里面|不妨|对于|关于|是为了|有可能|通过|因为|刚刚|往往|有时候|一般|经常|准备|我想|希望|比如|比如说|可能|那么|的确|同时|非常)$')
APPOSITION=re.compile(r'强调|原话|原样|保留|字眼|专门讲|他自己的话|别变|叫他|再来一次|再来一遍|附和|听见|听到|表演|对方|打招呼|每[天年月]每[天年月]|逐[一项个条]|马上就要|各有各的|说两次|再说|点名|着急|第一遍|特别特别|务必|的确如此|也一样|要的是|原本|念一遍|重要的事|哪怕|由谁|就要这样|没听|是的[，。]|没说|你说|强调|一定要|的确是|不行就|我再|好像说|语气|几个音|商量|我问|谁|问答|念叨|打了个|打了声|举例|这句话|后面那个|上一句|再讲一次|原因在于')
PROPER=re.compile(r'(?:叫|让|送|迎|帮|给|教|选|派|到|由|跟|等|见|找|拿|带|去|请|换|向|对|陪|催|看|选中|听|联系|介绍|邀请|轮到|交给|通知|嘱咐|看好|遇到|支持|鼓励|要求|想起|待|他的|她的|喜欢|相信|允许|那位|同学|老师|真是|这个名字)$')
PAST=re.compile(r'^(?:建立|实行|完成|拿到|确定|考虑|同意|发现|组织|推荐|带来|制定|购买|准备|提供|收到|提出|答应|体会|申请|成立|进行了|加入|发生|统计|收集|了解|学习|处理|解决|启动|改进|制定|设置|改造|恢复|做|开|想起|得出|实现|拿|讲|选择|开发|引入|做好|采取|找|安装|总结|进行了|形成|取得|签订|商量|确定|搜集|分享|参加|付出|给出|作出|参与|推出|研究|采取|用了|提高|完成|解决|用了|带动|准备)了$')
SOLID=re.compile(r'^(?:上班|下班|上课|下课|工作|培训|开会|运动|放假|出院|出门|考试|学习|比赛|上学|回家|开学|结束|到达|退休|放学|进门|毕业|休息|开业|上车|下车|开工|上午|早上|下午|中午|早晨|晚上|中间|周末|放假|开幕|开场|训练)$')


def bound(word,left,pause,rest):
    """Require a local grammar that cannot license ABAB as a natural word."""
    if not word or len(word)>8 or not re.fullmatch('[一-鿿]+',word):return
    if not re.fullmatch(r'(?:[，,]|[，,]呃[，,])?',pause) or not re.match('[一-鿿]{2,}',rest):return
    if re.search('[没别不勿零一二三四五六七八九十百千万两]',word) or word[-1] in '吧啊呀吗呢哦嗯呃':return
    if re.match(r'对[，。呀]|说|而且|不过|怎么|才|都是|真的|特别|也有|可不|是[的个不]|不过|不|没|肯定|正是|就是这|有点|的话说|呀|吧|本来|很重要|尤其|非常|这就|我叫|叫[了住]|我就|或者|又要|不就是|再来|你听|我想了想',rest):return
    root=left.rstrip('，,')
    if PROPER.search(root) or LEFT_REPLY.search(root) or root.endswith(word) or rest.startswith(word):return
    if not left and len(word)==1 and word not in ('这','咱','因','所','我','你','他','她','您'):return
    if ADJOIN.fullmatch(word):
        if re.search(r'没有|不用|不要|不能|刚才|完全|已经|就是要|主要是要|还没|千万|明明|怎么|是不是|当然|可以不|是否|很想|一定|应该是|你看',root[-7:]):return
        if not pause and not LOCAL_HEAD.search(left):return
        return bool(pause or len(word)>=3) and not re.match('的|了|是|就是|才|着|过|得|到底|好了|而已|同样',rest)
    if PAST.fullmatch(word):
        return not pause and RESULT.match(rest) and LOCAL_HEAD.search(left)
    if EDGE.fullmatch(word):
        return not pause and LOCAL_HEAD.search(left) and not re.match('一一|单独|慢慢|逐|分开|都|去|分别|各|或者|还|一样|一个|更|同样|全|也|按|依次|依然|差不多|如此|本来|自己|同学们',rest)
    if SOLID.fullmatch(word):
        return (not pause and (LOCAL_HEAD.search(left) or root.endswith(('那个','这个','具体到','比如说是','尤其是像')))
                and re.match(r'(?:[之以]?[前后](?:的|就|才|可以|需要|再|都|要)|的时候|期间|的时间|的[零一二三四五六七八九十两几]+点)',rest))
    if len(word)>1:return
    if word in '我你他她您' and not pause and left.endswith(('，',',')):
        return (len(root)>=3 and root.endswith(('的','之前','的话','以后','后来','刚才','最后','之后','那时候')) and
                re.match('还没|不行|不会|不想|不说|不能|不是|应该|要去|会去|准备|想要|觉得|需要|认为|可以|还要|没去|打算|更想',rest))
    if pause or not LOCAL_HEAD.search(left) or COMPLETE.match(word+rest):return
    if word=='以':
        return (re.search(r'作为(?:基础|前提|依据|标准|主题|目的|参考)|为(?:主|前提|例|准|基础|标准|目标|中心|核心|代表|依据)',rest[:24]) and
                not re.match('免|致|便|故|下|及|前|后|内|为|来|等|外|上|[东西南北]|期|往|色|示|至|此|利|图|求|及|身|字|音|价',rest))
    if word in ('先','再','也','就'):
        return bool(left and re.match(r'(?:统一|把|去|拿|发|来|写|让|安排|确认|联系|了解|处理|帮|查|看|汇报|考虑|找|给|问|讲|听|准备|试|做|介绍|检查|分析|解决|发现|进行|学习|整理|看看|要|得|能|可以|应该|开始|尽快|需要|会|从|讨论|参加)',rest))
    return BROKEN.match(word+rest) and not (word in '帮先就自进要当在开学' and
             (len(root)<2 or not re.search('(?:大家|就是|希望|应该|可以|会|都会|的|也要|需要|负责|正在|要先|咱们|我们|主要是|已经|都是|想要)$',root)))


def governed(x,plan,flow):
    if (plan.mode not in (1,3) or plan.score<.963 or SOUND.search(x) or MEANING.search(x)
        or FRAMED.search(x) or APPOSITION.search(x) or re.search('[？?！!；;：:、]|嗯嗯',x)):return
    if ''.join('KOCLRT'[k]for k,i,j in plan.groups) not in ('OLK','OCLK','KOLK','KOCLK'):return
    (_,a,b),(_,c,d)=[z for z in plan.groups if z[0]in (OUT,NEW)]
    if min(plan.confidence[a:d])<.923:return
    word=x[a:b]
    if not x[c:].startswith(word):
        # The tagger sometimes marks only the end of the first copy
        # immediately before an interjection. Expand only through identical
        # characters when a bound phrase on both sides is complete.
        v=x[c:d]
        if not (x[b:c]in ('，呃，',',呃,') and v.endswith(word) and x[:b].endswith(v)
                and ADJOIN.fullmatch(v) and len(v)>=2):return
        word=v
        a=b-len(v)
    if len(x[c:])<len(word)+3:return
    if not bound(word,x[:a],x[b:c],x[c+len(word):]):return
    if len(word)>=2 and x.count(word)!=2:return
    result=x[:a]+x[c:]
    if len(result)<7 or len(result)<.62*len(x) or re.search(r'[，,][，,。！？]|^[，,。！？]',result):return
    if result[:a]+x[a:c]+result[a:]!=x:return
    return result,(0,1)

