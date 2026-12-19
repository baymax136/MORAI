"""Guarded 0.6 decisions over a model's token-level posteriors."""
import re

from codec import BLANK,DELETE
from utterance import INTENT,WARNING,CLAUSE,JOINED,NOUN,ADVERB,SHORT
from writing import ALERT,SAFETY,ACTIONS,QUALIFIED,MODAL,NUMERIC,REPORT

# A distant topic can support a choice, but must never overrule a local
# positive sense of the original word, e.g. a URL in a networking discussion.
SENSES={
 "链接":("网络|信号|蓝牙|耳机|无线|传输|配对|设备|客户端|断开|中断|连接|链路|服务器|远程|重连",
         "邀请|购买|网页|网址|分享|跳转|链接地址|复制|超链接|发给|点击|短链|收藏|下载|发送|转发|商品|二维码|粘贴|发来|视频链接"),
 "服务区":("主机|内存|网络|数据中心|硬盘|宕机|后台|机房|磁盘|运行|重启|崩溃|节点|扩容|端口",
          "高速|交通|公路|停车|充电|休息|加油|车站|餐厅|洗手间|导航|出口|地图|途经|路上|吃饭"),
 "全线":("管理员|账号|授权|拒绝|访问|读写|用户|查看|读取|写入|目录|文件|系统",
         "地铁|火车|列车|通车|道路|线路|交通|公交|停运|涨价|调整|恢复|铁路|施工|投产|飘红"),
 "登陆":("登录|账号|用户|密码|验证|网站|身份|平台|系统|注册|访问|设备|扫码",
         "岛|台风|风暴|海|沙滩|部队|军队|舰|大陆|沿岸|沿线|月球|火星"),
 "日记":("系统|出错|服务|报错|记录|程序|错误|运行|应用|后台|调试|进程|崩溃|故障|监控",
         "写日记|写了|日记本|手写|他的|她的|生活|日记里|旅行|私人|笔记|心情|写一|翻开|读一|我的日记"),
 "超市":("失败|等待|连接|访问|接口|请求|网络|加载|客户端|断开|服务器|调用|响应",
         "买|逛|收银|开门|购物|打折|附近|商店|货|门口|采购|路过|楼下|走进|关门|超市里|去超市"),
 "重视":("重连|自动|延时|重试|超时|故障|断开|请求|下载|再次|失败|接口|间隔|延迟|发起",
         "重视这|重视那|重视他|重视她|很重视|值得|需要重视的|高度|足够|十分|非常|应该重视|特别|重视程度|重视的|重视问题"),
 "相应":("请求|等待|卡顿|延迟|耗时|卡死|服务|应用|无响应|接口|系统|速度|时间|时长|客户端",
         "文件|相应的|措施|改动|调整|处理|相应人员|说明|政策|材料|通知|方案|相应操作|费用|标准|办法|相应位置|规则"),
 "语言":("识别|听写|录音|麦克风|声音|说话|朗读|音频|通话|话筒|听筒|口述",
         "编程|设置|学习|切换语言|语言表达|机器语言|自然语言|语种|翻译|英语|中文|汉语|界面语言|语言模型|语言学|外语|系统语言"),
 "借口":("前端|后端|服务|请求|程序|调用|开发|鉴权|参数|返回|通信|文档|数据",
         "迟到|找借口|找个|只是|推脱|理由|编借口|托词|请假"),
 "配制":("文件|参数|更新|环境|系统|网络|程序|软件|设置","溶液|药|水|试剂|材料|浓度|比例|液体|实验"),
 "调式":("远程|程序|软件|代码|断点|开发|运行|控制台","音乐|歌曲|乐曲|弹奏|旋律|音阶|钢琴|音调"),
 "缓冲":("浏览器|网页|数据|图片|内存|清空|清理|本地","缓冲区|缓冲地|缓冲时间|播放|视频|减震|冲击|预留|缓冲带"),
 "显式":("屏幕|提示|状态|菜单|桌面|弹窗","声明|地|类型|指定|转换|调用|参数|显式设置"),
 "像机":("照片|摄影|拍照|镜头","摄像机|影像|录像"),
 "自燃":("风景|地理|环境|生态|景观|科学","起火|燃烧|打火|车辆|火灾|电池|汽车|漏电")
}
META=re.compile("原话|照着|原文|逐字|原句|念出|拼写|姓|名字|网名|叫作|读作|怎么写|原词|错字|引用|故意|保留写法|写成|不要改|无需修改|说的是")
FILLER=re.compile(r"(?:(?:嗯+|呃+|额|啊|哦|噢|哎|诶|那个|这个|就是|怎么说呢)){1,3}$")
STUB=re.compile(r"(?:那个|这个|就是|可能|好像|我们|准备|可以|应该|然后|今天|现在|当时|[还要的地得呢了有个是在去把能想就给到])$")
DANGER=re.compile("警惕|重复|救命|强调|一遍一遍|连续喊|大喊|叮嘱|逐个|一字|坚决|真是|太好了|小心|紧急|务必|当然|不是说|不允许|再来一遍")
INDEXED=re.compile(r"[A-Za-z0-9]|百分之|毫秒|秒钟|小时前|点钟|公[里斤]|[年月日次万亿]")
END=re.compile("不要|不能|没有|不准|别再|拒绝|避免|不要把|禁止|不许|不是|已经|从来没")
ADDED=re.compile("再|先|今天|其实|还是|现在|下周|昨天|明天|周末|一会儿|下午|早上|晚上|这边|我|我们|就|马上|已经|打算|想要|准备|还要")
CUE=re.compile("说错了|不对|口误|我是说|应该是|啊不|哦不|噢不|不对不对")
VERBS=re.compile("安排在|改成|换成|定在|改为|放在|送到|约在|送给|寄给|寄到|改到|放到|选用|换为|换到|拿|买|改|找|坐|订|约|带|吃|要|用|叫|选|去|喝|寄")
DISAGREE=re.compile("也不|也没|也很|也太|也会|也要|也得|也有|也可能|行吗|合适吗|到底|都不|不对吗|对不对|哪个|还是|也错|才对吗|也一样|行不行|还是不|又不|也对|的话")
LINKED_PAUSE=re.compile("以前$|以后$|之前$|之后$|阶段$|开头$|的时候$|的话$|时$|期间$|^从|^在|^当|^等到")
LIMITS=re.compile("不|没|否|未|必|别|暂|禁|无|取消|强制|切勿")


def route(editor,words,marks,weights,prior,specialist):
    from polish import CHANGE
    for i,w in enumerate(words):
        # Explicit change markers are short Chinese phrases. Keep word
        # offsets aligned even with numbers and English tokens nearby.
        if w in "不我说口应哦啊噢改等" and CHANGE.match("".join(words[i:i+6])):
            lo,hi=max(0,i-10),min(len(words),i+8)
            if ((prior[i:i+2].argmax(1)==1).all() and
                    (specialist[i:i+2].argmax(1)==1).all() and
                    any(prior[k,1]>prior[k,0] for k in range(lo,i))):
                weights[lo:hi]=1.
    for i,w in enumerate(words):
        for bad,good in (*editor.confusions.get(w,()),*editor.spoken_terms.get(w,()),
                         *editor.context_terms.get(w,())):
            end=i+len(bad)
            if words[i:end]!=list(bad) or any(marks[i:end-1]):
                continue
            delta=[(k,editor.ids[y]) for k,y in enumerate(good,i)
                   if words[k]!=y and y in editor.ids]
            if not delta or any(j>=prior.shape[-1] for _,j in delta):
                continue
            # Keep both positions of a multi-character legacy proposal
            # together. Otherwise mixing an uncertain first character with
            # a confident second one may destroy an accepted whole word.
            # joint_terms() still requires a local anchor and its own odds.
            joint=(len(delta)>1 and editor.anchors.get(good) and
                   all(prior[k,j]>prior[k,1] and prior[k,j]-prior[k,0]>-1.7 for k,j in delta) and
                   sum(float(prior[k,j]-prior[k,0]) for k,j in delta)>3.22)
            if joint or all(prior[k,j]>prior[k,0] and prior[k,j]>prior[k,1] for k,j in delta):
                for k,_ in delta:
                    weights[k]=1.
            elif ((bad,good) in editor.context_terms.get(w,()) and
                  all(specialist[k,j]-max(specialist[k,0],specialist[k,1])>3.0 for k,j in delta)):
                for k,_ in delta:
                    weights[k]=0.


def context(editor,words,marks,predicted,confidence,approved):
    text="".join(words)
    for i,ch in enumerate(words):
        for bad,good in editor.context_terms.get(ch,()):
            j=i+len(bad)
            if words[i:j]!=list(bad) or any(marks[i:j-1]):
                continue
            delta={k for k in range(i,j) if words[k]!=good[k-i]}
            if not delta or not all(predicted[k]==good[k-i] for k in delta):
                continue
            if DELETE in predicted[i:j] or any(predicted[k]!=BLANK for k in range(i,j) if k not in delta):
                continue
            left="".join(words[max(i-26,0):i])
            right="".join(words[j:j+26])
            start=i
            while start>max(0,i-10) and not marks[start-1]:
                start-=1
            end=j
            while end<min(len(words),j+10) and not marks[end-1]:
                end+=1
            near="".join(words[start:end])
            if (META.search(left[-14:]) or INTENT.search(left[-16:]) or
                    re.search("[a-zA-Z0-9]",left[-1:]+right[:1]) or
                    len(text)<5):
                approved.difference_update(delta)
                continue
            if SAFETY.search(left[-5:]+bad+right[:4]):
                continue
            anchored=bad in SENSES
            if anchored:
                topic,veto=SENSES[bad]
                if re.search(veto,near):
                    approved.difference_update(delta)
                    continue
                if not re.search(topic,left+right):
                    continue
            elif bad in editor.ambiguous or bad in ("电化","手表","相同","显示"):
                continue
            if all(confidence[k]>=(.90 if anchored else .945) for k in delta):
                approved.update(delta)


def match_restart(head,following):
    """Can the next take account for the interrupted words, in order?"""
    if following.startswith(head):
        return len(head),True
    if len(head)<3:
        return 0,False
    for size in (1,2,3):
        if len(head)-size<2:
            continue
        if (STUB.fullmatch(head[-size:]) and following.startswith(head[:-size]) and
                not LIMITS.search(head[-size:])):
            return len(head)-size,False
    # Permit a short insertion inside the resumed copy, retaining the new detail.
    if len(head)>=4:
        for k in range(2,len(head)):
            for size in (1,2,3):
                if (ADDED.fullmatch(following[k:k+size]) and
                        following[:k]+following[k+size:len(head)+size]==head):
                    return len(head)+size,False
    return 0,False


def protect_start(head,left,following):
    if (META.search(left[-18:]) or INTENT.search(left[-18:]+head) or
            ALERT.search(left[-12:]+head) or DANGER.search(left[-12:]+head) or
            WARNING.search(re.sub("能不能|可不可以","",head)) or
            (JOINED.search(left) and not re.match("我|你|他|她|咱们|大家|如果|接着|然后|所以",head)) or
            SAFETY.search(head) or ACTIONS.search(head) or QUALIFIED.search(head) or
            re.search(r"[A-Za-z0-9]",head) or NUMERIC.search(ADVERB.sub("",re.sub("一[个件]$","",head))) or
            re.search("不要|不许|不准|拒绝|切勿|禁止",head) or
            re.search("也是|的意思|的原因|的理由|就是指|也不|一共|都得|都要|都应|又是|的目的|也都|而是",following[:4])):
        return True
    return False


def repetitions(words,marks,prob):
    """Find locally supported restarts. Score the whole crop, not just a token."""
    n=len(words)
    for i in range(n-4):
        if prob[i,1]<.10 or not re.fullmatch("[一-鿿]",words[i]):
            continue
        left="".join(words[max(0,i-24):i])
        for j in range(min(i+24,n-3),i+1,-1):
            if words[i:i+2]!=words[j:j+2] or any(m in ("！","；","、","：") for m in marks[i:j]):
                continue
            abandoned="".join(words[i:j])
            if len(abandoned)!=j-i or not re.fullmatch("[一-鿿]+",abandoned):
                continue
            following="".join(words[j:j+32])
            cue=FILLER.search(abandoned)
            head=abandoned[:cue.start()] if cue and cue.start()>=2 else abandoned
            width,exact=match_restart(head,following)
            if not width or j+width>=n or len(set(head))<2:
                continue
            right=following[width:]
            if protect_start(head,left,right) or right.startswith(("也","才","就会","怎么办","不能","是不是")):
                continue
            if marks[j+width-1] in ("。","！","？","；","、"):
                continue
            linked=(CLAUSE.match(head) or re.match("请|麻烦|能|关于|还有|打算|等|刚|原来|希望|你|想|让|如果|大概|今天|目前",head))
            # No standalone complete assertions, false enumeration, or a new time/topic.
            if (not right or (marks[j-1] and marks[j+width-1] and not linked) or
                (len(head)==2 and not (head in SHORT or linked or cue)) or
                (marks[j-1] and (head.endswith(("吧","吗","么")) or NOUN.match(right))) or
                (not linked and marks[j-1] and re.match("以前|之后|有|前|时|以后|之前|后",right))):
                continue
            if any(m=="？" for m in marks[i:j]) and not (len(head)>=4 and linked and exact):
                continue
            if not exact and (MODAL.search(head) or LIMITS.search(head[2:]) or NUMERIC.search(head)):
                continue
            support=prob[i:j,1]
            avg=float(support.mean())
            if (avg>=(.72 if exact and len(head)>2 else .87) and
                    float((support>.50).mean())>=.65 and float(prob[j:j+width,1].mean())<.60):
                yield i,j,j+width
                break


def repair(words,marks,prob):
    # Require a repeated governing verb and an unambiguous spoken revision cue.
    text="".join(words)
    if not CUE.search(text):
        return
    for i in range(1,len(words)-4):
        if prob[i,1]<.78:
            continue
        left="".join(words[max(0,i-18):i])
        if (META.search(left) or REPORT.search(left) or SAFETY.search(left[-10:]) or
                LIMITS.search(left[-8:]) or ALERT.search(left)):
            continue
        for k in range(i+1,min(len(words)-2,i+8)):
            cue=CUE.match("".join(words[k:k+6]))
            if not cue or (k>0 and words[k-1]=="对"):
                continue
            verb=VERBS.match("".join(words[k+len(cue[0]):k+len(cue[0])+4]))
            if not verb or not left.endswith(verb[0]):
                continue
            end=k+len(cue[0])+len(verb[0])
            if end>=len(words) or any(m in ("？","！","：","；") for m in marks[i:end]):
                continue
            old="".join(words[i:k])
            tail=end
            while tail<len(words) and tail<end+16:
                tail+=1
                if marks[tail-1] in ("。","！","？","；"):
                    break
            after="".join(words[end:tail])
            if (len(after)<2 or after.startswith(old) or LIMITS.search(old+after) or
                    re.search(r"也(?!许)",after) or
                    SAFETY.search(old+after) or QUALIFIED.search(old+after) or DISAGREE.search(after) or
                    INDEXED.search(old+after) or NUMERIC.search(old+after) or ACTIONS.search(old+after)):
                continue
            evidence=prob[i:end,1]
            if float(evidence.min())>=.6 and float(evidence.mean())>=.90:
                yield i,end


def reconcile(words,marks,actions,probs,waived):
    def apply(i,j):
        actions[i:j]=[DELETE]*(j-i)
        waived.update(range(i,j))
    def recover(i,j):
        actions[i:j]=[BLANK]*(j-i)
        waived.difference_update(range(i,j))
    # Repeated assertions separated by list punctuation often carry
    # emphasis. A pause following BOTH complete takes is not a restart.
    from utterance import restart_spans
    for i,j,n in restart_spans(words):
        end=j+n
        head="".join(words[i:j])
        if (j==i+n and n>=3 and marks[j-1] and marks[end-1] and
                not LINKED_PAUSE.search(head) and not CLAUSE.match(head) and
                (re.match("谁都|人人|处处|每天|家家|大家都|他们都|哪儿都",head) or
                 re.match("可是|可就|但是|不过|然而|可惜|难道|却|偏偏","".join(words[end:end+4]))) and
                all(actions[k]==DELETE for k in range(i,j))):
            recover(i,j)
    # If nested starts share a continuation, accept the leftmost complete
    # alignment. A shifted suffix must not consume the first token of the
    # surviving take. Treat genuine chains separately below.
    committed=set()
    occupied=set()
    for i,j,end in sorted(repetitions(words,marks,probs),key=lambda x:(-x[2],x[0],x[1])):
        if (occupied.intersection(range(i,end)) or (i and actions[i-1]==DELETE) or
                any(actions[k]!=BLANK for k in range(j,end)) or
                any(actions[k] not in (BLANK,DELETE) for k in range(i,j))):
            continue
        apply(i,j)
        occupied.update(range(i,end))
        committed.update(range(j,end))
    # Handle successively longer beginnings. Each earlier start must be a
    # literal prefix of the final take and carry its own deletion evidence.
    for j in sorted(committed):
        if j==0 or actions[j-1]!=DELETE:
            continue
        start=j
        while start>0 and actions[start-1]==DELETE:
            start-=1
        if j-start<3 or words[start:start+2]!=words[j:j+2]:
            continue
        for i in range(max(0,start-14),start-1):
            head="".join(words[i:start])
            if (start-i>=j-start or words[i:start]!=words[j:j+start-i] or
                    any(m in ("、","：","；","！","？") for m in marks[i:start]) or
                    protect_start(head,"".join(words[max(0,i-20):i]),"".join(words[j+len(head):j+len(head)+8])) or
                    not all(a in (BLANK,DELETE) for a in actions[i:start]) or
                    float(probs[i:start,1].mean())<.80):
                continue
            apply(i,start)
            break
    for i,end in repair(words,marks,probs):
        if not any(k in committed or actions[k] not in (BLANK,DELETE) for k in range(i,end)):
            apply(i,end)
    # Two objects may differ only by a possessive suffix. A question can
    # also be repeated as the topic of a separate answer. Don't collapse
    # either construction, even if both networks voted for deletion.
    for i,j,n in restart_spans(words):
        if j!=i+n or not marks[j-1] or n<2:
            continue
        head="".join(words[i:j])
        tail="".join(words[j+n:j+n+8])
        left="".join(words[max(0,i-15):i])
        possessive=(head.endswith(("我","你","他","她","它","我们","你们","他们","她们")) and
                    tail.startswith("的") and len(tail)>1)
        question=(re.search("能不能|可不可以|要不要|有没有|会不会|是不是|行不行|是否|去哪|怎么|为什么|多少",head)
                  and (re.search("问|想知道|不清楚|不确定|告诉|讨论|确认",left)
                       or re.match("还[得要]|得看|取决于|就看|要看|谁也|看情况",tail)))
        if possessive or question:
            for k in range(i,j+n):
                if actions[k]==DELETE:
                    recover(k,k+1)
