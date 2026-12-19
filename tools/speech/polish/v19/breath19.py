"""Identify internal hesitations under a complete spoken turn.

Allow a later question or dependent clause to survive verbatim. Do not
remove a question's reply or a sound that is the subject of the utterance.
Every accepted interval is bound to an OUT region of a trained flow plan.
"""
import re
from turnspan19 import OUT,CUE,NEW
import selective19 as sub

VOICE=re.compile(
    r'答[应复话]|接[话下]|他回|她回|回了|应[了声]|问[我他她你]|开口|出声|第.{0,3}声|几声|两声|一声|嗓子|声带|咳|嗝|嗓音|语气|口癖|'
    r'打[呃嗝]|呃[逆呃]*[嗝啊哼哦哎呀呵嗬哈呦哟嗷噫]|呃(?:呃)?[，,]?(?:好吧|有啊|真的[？?]|知道了|收到|谢谢|可以[了吧啊]|'
    r'行[，。啊]|下一个|是[的啊]|了[个一声]|的(?:意|发|说|含|读|写|字|声|音)|(?:这|那|一)个字)|'
    r'本身就是|这个字|这几个字|例句|标记|读音|拟声|嗯哼|嗯哪|表达方式|写出来|原[样句意]|\S+的回复|举例|难道|(?:这样|这么|怎样|怎么)(?:说|讲|用|写|念)|在问|是不是说|语音|'
    r'答题|保留|反复|重复|听[到见]|打[了的着]?个呃|连着打|[在地]学|当作|倒吸|呻吟|讨论[的这那]?个?[嗯呃]|[嗯呃]表示|感叹词|发出|'
    r'改口|从前|刚才[那这]|换个说法|重来|误会|我以为|还[没未]定|不是要|没决定|同一个|当时说|模仿|不要去|对[话答]|同学说|唱|念')
REPLY=re.compile(
    r'(?:哪里|去哪|多少|几点|什么|怎么|为什么|谁|要不要|怎么样|好不好|能不能|你能|能否|有没有|是不是|会不会|行不行|对不对|对吧|'
    r'可以不|收到没|是否|什么时间|到底|有问题|你觉得|您觉得|你们觉得|问一下|我问|你问|收到|听到|你说|[吧吗嘛呀啊呢么没]|[？?])[^。！!]{0,11}$')
SPLICE=re.compile(
    r'(?:有一些|很多|一些|这种|这个|那个|一些个|这些|那些|一种|其他|包括|还有|需要|得到|准备|带着|大家|他们|我们|你们|咱们|所以|'
    r'以及|一个|比较|非常|还是|然后|现在|为了|通过|下来|我觉得|已经|之间|进行|这么|另外|一起|随时|会有|得到|关于|要去|一点|'
    r'主要是|作为|的|在|从|都|是|叫|给|就|要|也|有|更|想|往|像|和|让|上|用|再|去|做|到|来|把|跟|对)$')
CONFIRM=re.compile(
    r'^(?:[了的着得过吗嘛吧呀啊哦哼嗯呃]|对不起|不同意|有点儿像|有啊|可以[，,。吧呀]|可以的|行[，。啊]|好[的，。啊呀]|对[，。啊]|真的|'
    r'知道|明白|不是[，。]|不清楚[，。]|没错|不行|不能[，。]|没[有事][，。]|是[啊的，。]|答应|不要了|行了|怎么了|你[问说]|请讲|'
    r'我[听晓明答说]|我知道|我懂|我收到了|我也是|不对|等一下|其实不是|再说|等等|没有[呀啊]|有[，。]|什么呀|以下是|我再想|我明天)')
BIND=re.compile(r'(?:有一个|一些|正在|以及|每个|这种|所有|一起|非常|需要|一个|属于|还要|随时|比较|比如|做一个|进行|的那个)$')
SUFFIX=re.compile(r'^(?:继续|方面|情况|介绍|指导|参加|开始|进行|检查|人员|产品|专业|问题|提高|准备|特点|方案|会议|考核|培训|活动|课程|项目|机会|过程|想法|努力|需要|困难|处理|信息|事情|工作|方面|思路|时间|意见|要求)')
CLOSED=re.compile(r'[。！？?!；;\r\n]')
QUOTED=re.compile(r'(?:[提说讲问答告诉读喊念叫唱]|发了|听到|听着|来了个|发出|答道|张口|原词是|叫做|有个|有一个|只说|说话就|讲了|喊了|之前是|把它|这声|换成)$')
SEPARATED=re.compile(r'如果|假如|除非|只要|要是|万一|即使|或者|否则')


def guard(text,flow):
    import passageflow19 as passage
    if not 9<=len(text)<=94 or not re.search('呃|嗯',text):return False
    if not re.fullmatch('[一-鿿，,。！？？！、；;?!0-9A-Za-z ]+',text):return False
    if any(z.search(text)for z in (VOICE,sub.FRAMED,sub.SOUND,flow.NEGOTIATION,flow.CONTRAST,
                flow.DISTINCT,flow.INTERROGATIVE,flow.PERFORMANCE,passage.AMEND,passage.SLIP)):
        return False
    return not passage.occupied(text,flow)


def range_for(x,i,j,flow):
    sound=x[i:j]
    if sound not in ('呃','呃呃','嗯'):return
    lead=x[:i]
    left=lead.rstrip('，,')
    stop=j+int(x[j:j+1]in (',','，'))
    y=x[stop:]
    if len(y)<3 or not re.match('[一-鿿]{2,}',y) or CONFIRM.match(y) or sub.RIGHT_REPLY.match(y):return
    if not lead:
        if sound=='呃' and stop>j and not re.match('我[，。]|哎|你听|怎么|那好|谢谢',y):return stop
        return
    if len(left)<2 or QUOTED.search(left) or REPLY.search(left) or sub.LEFT_REPLY.search(left):return
    if re.search(r'[嗯呃]|[问说讲喊听答叫打念][了着过]?个?|[A-Za-z0-9]',left[-2:]):return
    if re.search(r'[呃嗯]',y[:2]) or lead.endswith(('。','？','?','!','！','；',';','、')):return
    if re.search(r'[，,](?:我|你|我们|您|我想|他|她|我觉得)?$',lead) and y.startswith(('要','会','想','觉得','准备')):return
    if re.search(r'[？?][^，,。；;！？]*$',left):return
    recent=CLOSED.split(left)[-1]
    if len(recent)<2:return
    if sound=='嗯':
        # Only a single pause inside a governed constituent, never an
        # independent response between two complete clauses.
        if (SEPARATED.search(recent) or not BIND.search(left) or not SUFFIX.match(y)
                 or lead[-1]in '，,' and j==stop):return
        return stop
    if left!=lead:
        if any(left.endswith(y[:n])for n in range(2,min(len(y),7)+1)):return
        if SEPARATED.search(recent) or left.endswith(('就好','好','不错','行','也行','可以','也可以','好的','对','没错','后来','当然')):return
        if stop==j and not SPLICE.search(left):return
        return stop
    if SPLICE.search(left) and not left.endswith(('以后','以上','以下','想想','觉得要','要是','只有','好像是','说是','说了','没有','以为是')):
        return stop

def select(editor,x,flow):
    if not guard(x,flow):return
    plan=flow.predict(editor,x)
    if plan.mode not in (2,4) or plan.score<.962:return
    spans=[]
    for k,i,j in plan.groups:
        if k!=OUT:continue
        end=range_for(x,i,j,flow)
        if not end or end>=len(x) or plan.tags[end]!=NEW:continue
        if end>j and plan.tags[j]!=CUE:continue
        if min(plan.confidence[i:end])<.941 or plan.confidence[end]<.76:continue
        if spans and spans[-1][1]>=i-1:continue
        spans.append((i,end))
    if not 1<=len(spans)<=4:return
    y=x
    for a,b in reversed(spans):y=y[:a]+y[b:]
    if len(y)<8 or len(y)<.73*len(x) or re.search(r'[，,][，,。！？]|^[，,。！？的了吧]',y):return
    check=y
    for a,b in spans:check=check[:a]+x[a:b]+check[a:]
    if check!=x or CLOSED.findall(x)!=CLOSED.findall(y):return
    return y,dict(flowPreview=1,flowFiller=len(spans),flowRepeat=0,localFiller=1)
