"""Optional disfluency preview. A model prediction must have an exact
local inverse. No generated text, substitutions or word reordering here.

Revision (if requested by this mode) runs independently, once. The preview
and any accepted revision must be undone as one operation. Audio eligibility
is checked against the unmodified, verified transcript.
"""
import re
import numpy as np
from turnspan19 import KEEP,OUT,CUE,NEW,log_scores,render
from turnrules19 import estimate,HISTORY,FORBID
from polish19 import LITERAL,CONTRAST,DISTINCT,VERSIONS,term_change,revise
import reported19
import revise19
import projection19

CANDIDATE=re.compile(r'([一-鿿]{1,7})[，,]?(?:[嗯呃][，,]?)?\1|[呃嗯]')
MENTION=re.compile(
    r'(?:说|念|读|讲|唱|叫|问|喊)得?(?:太|有点|特别|非常|那么|这么|也太|很|比较)?(?:小声|大声|慢|轻|重|响|快|清楚|不清楚|模糊)|声音|音量|语速|声调|重读|读法|用法|意思不一样|同一个意思|不同的意思|(?:怎么|不同|一样|相同|几种|其他|别的|几样|两个|另外|什么|怎样)(?:的)?(?:解释|含义|意思|读音|理解|写法)|第一遍|第二遍|发声|吞音|发出来|那个音|重复|一字|照着|没改|不改动|标点|拟声|一声|嗯[哼哪呢哒哎]|[打止]呃|呃逆|呃[唷啊哈哦呀]|咳嗽|结巴|卡壳|磕巴|语气|叠词|强调|原句|原音|原封|按原|口头禅|'
    r'语音词|停顿|拖长|语调|答应|答复|同意|应声|回答|回应|回复|点头|打招呼|招呼声|打嗝|应了|催促|肯定的|'
    r'对话|配音|请读|请念|跟读|朗诵|保持|称呼|叫做|名叫|名字|姓名|网名|昵称|代号|笔名|记录|照搬|转述|'
    r'用了.{0,3}(?:个|次)|几个字|第.{1,3}个字|个(?:字|音)|去掉|别删|不删|保留|[删抄写]掉|照原|改写|改动|'
    r'[：:《》“”"「」『』‘’【】\[\]（）()\r\n\t]|[\w.]+@|https?://|(?:[我你他她您]们?|大家|孩子|母亲|父亲|老师|同事|爸爸|妈妈|对方|老板|小[一-鿿])(?:还|又|跟我|之前|当时|刚才|就是)?(?:说道|说过|说了|说，|讲了|说的|问道|问我|叫我|喊|念)')
CONDITION=re.compile(r'要是|如果|假如|除非|只要|只限|或者|要不然|要不要|到底|否则|即使|无论|万一|(?:等|待).{1,9}(?:再说|为准)|两个选择|[？?]|[吗嘛呢么]，嗯')
NEGOTIATION=re.compile(r'不对|不是不是|改成|换成|改口|更正|口误|说错|说反|我收回|最后改|重新说|说清楚|还是改|前面那句|等一下|准确地说')
PRONOUN=re.compile(r'^(?:[我你他她您它]们?|咱们|大家)')
SUBJECT=re.compile(r'(?:^|[，,。！]|因为|所以|不过|然后|就是|其实|但是|于是|当时|目前|现在|反正|只不过|毕竟|刚才|刚刚|而且|总之|认为|觉得|感觉|希望|我想|估计|那么|可能|后来|还有|尤其|比如说|比如|譬如|一般来说|就是说|而|但|那|就|并且|比如说是|结果|也许|只能说|反而|这样的话|在于|看起来|反过来|可以说|本来|确实|如果说|这时候|然后呢|没有办法|同时|说实话|好像)$')
ECHO=re.compile(r'^(?:然后|就是|所以|因为|而且|但是|就是说|其实|比如说?|不过|并且|对于|主要是|目前|刚才|基本上|关于|这个时候|这个事情|这种|这个|那个|这些|那些|这边|那边|这|那|就|也|都)')
FRACTION=re.compile(r'^(?:我|你|他|她|您|它|咱|这|那|其|所|因|并|然|比|但|目|主|基|关)')
TRAILING=re.compile(r'^(?:[,，。！!？?、；;]|哈|啊|哪|耶|呢|呀|哎|么|嘛|吧|哼|哟|嗯|哦|呃|嗝|呷|[零一二两三四五六七八九十0-9])')
FILLER_LEFT=re.compile(r'(?:可以|需要|没有|觉得|因为|我们|大家|还是|会|特别|感觉|其实|认为|那个|这个|一种|一个|希望|比较|是|让|把|有|的|他|她|我|你|也|就|都|比如|已经|尽量|就是|现在|主要|可能|然后|所以|关于|再|而且|但是|那么|还|在|能|想|做|给|尽快|一方面|可能是|还有|考虑|建议|的话|准备|进行|以及|包括|一下|看一下|就是说|应该|有点|刚才|决定|打算|这样|目前)[，,]?$')
FILLER_RIGHT=re.compile(r'^(?:好[的吧啊呀了，。！]|行[，。！吧啊]|对[，。！呀啊]|是的|是[，。！啊呀]|可以[，。吧啊]|有[，。！]|没[有错][，。]|同意|知道|明白|收到|我知道|我明白|[，。；：、！？,.；;:!?]|不行|当然|就是[，。！]|成[，。！]|好[，。！]|谢谢|您说|你说|答|哼|了一|一[下声]|嗯|呃|啊|哎|哦|个字)')
PAUSE=re.compile(r'(?:[，,]|[，,][呃][，,])?')


# Even a benign edit may be misleading when the user is preserving a
# performance, comparing speakers or giving a high-consequence instruction.
PRESERVE=re.compile(
    r'(?:别|不要|不能|不必|不许|无需|不用|切勿|不可以|不得|禁止|不可)(?:再|给我|帮我|替我|随便|擅自|自动|随意|轻易|帮忙|私自|进行|有任何|作任何|做任何){0,3}'
    r'(?:润色|改写|简化|删|动|调整|省|修[改正]|加工|纠错|整理|改动|增加|改[掉变]|美化|处理|编辑|合并|略去|改正|动手|压缩|缩短|精简)|'
    r'(?:不要|不能|切勿|勿|别|不许|无需|不必|禁止|不可)(?:把|将|给我把|替我把).{0,16}(?:省[去略]|删除|删[减掉]|剪掉|去掉|丢下|拿走|精简|改[了成动掉写]?|略去|修正|拿掉|省了|弄错|折叠|去重|漏掉)|'
    r'重叠的字|重叠音|说两遍|连着[说念]|口音也|字字|只做记录|不要落下|别落下|原原本本|原先的用词|原来的说法|'
    r'模仿|演绎|练习|作为示范|说话方式|念白|歌词|课文|字句|绕口令|听写|问答|数一数|朗读|背诵|字幕|(?:记下|记住|抄下|摘录|摘抄|听到|听见|学说|写下|放慢|重播|重放|我学|请学|模仿|演示|学他|学她|学你|在学).{0,12}(?:说|讲|一段|这段|样|话|句|内容|声音)|'
    r'(?:另一位|对面|另外|两位|两边|两个|两人|同一|双方|俩人|他俩|其余|别人|有人|几位|其他|主持|嘉宾|当事人|小[一-鿿]).{0,7}(?:说|讲|念|发言|插话|声音|读|喊|问|聊|讨论|建议)|'
    r'不是.{0,8}(?:决定|结论|安排|最终|意图|定论|定稿|定案)|(?:还要|还得|先|等|回头|让|需要|暂时|回去|打算).{0,6}(?:商量|核实|征求|再决定|再考虑|想想再)|'
    r'地址|寄给|寄到|寄往|邮寄|票据|证件|借[钱款]|钱款|保密|密钥|认证|银行卡|账号|票号|门禁|开门|锁|启动|关掉|停用|关闭|签字|解密|'
    r'确认[码函]|[取存提汇]款|[转汇]钱|取消[订预]|删[除掉改]|[取快]件|账[单号]|单位[名地]|姓名|身份证|代签|用印|授权|开票|支付|急救|去医院')
INTERROGATIVE=re.compile(r'(?:是不是|有没有|行不行|会不会|要不要|好不好|能不能|听清了|清楚了|可以不|[没吗吧呢么嘛])[一-鿿]{0,9}[，,]?[嗯呃]')


# Preserve discourse-level instructions even when they occur after the
# candidate. A missing question mark in a dictation draft cannot make the
# following hesitation part of the same speaker's sentence.
PERFORMANCE=re.compile(
    r'(?:开头|末尾|最后|中间|第一个|前面|后边|起首|结尾|句首|句尾|前头|第二个|第一个词|一开始).{0,6}(?:是|有|加|用|来|带|念|读|放)(?:上|着|一个|个|两个|这声|这一个|一声){0,2}[，,]?[呃嗯]|'
    r'(?:第[一二三四五六七八九十几0-9]|最后一|前一|这[几两一]?|那[几两一]?|先前那|之后那|开头那|刚才那|后面那|前面这|又一|刚才那两)声|'
    r'(?:演[示了过]|表演|示范|学着|学了|扮演|再学|演给|做一个动作).{0,8}(?:话|遍|次|样子|发音|句子|声音)|'
    r'(?:上一|先前|前一|另一个|第二个|第二|第一|最后一|原来|原先|之前|上次|刚才|初始|过去|以前)(?:次|种|个|位|那次|那个|那一|那种|的|用的|采用的){0,2}(?:版本|说法|意见|建议|原话|发言|选择|决定|用语|安排原文|几个字)|'
    r'(?:能否|可否|是否方便|有谁|谁愿|谁来|谁想|谁能|请问|你们要|愿不愿意|你想不想|有没有人|听过没|明白了没|怎么样|难道|咋办|在哪里|哪一个|去哪儿|可以吗|找谁|谁去|谁在|有谁在|你们觉得|你同意|你认为|有没有空|你能帮|能让|能帮我).{0,16}[，。,！!、]?[呃嗯]|'
    r'(?:第一|另一|另外一|上|前一|后一|第二|其他|别的|刚才那|那)(?:位|个人|一方|一组).{0,5}(?:声音|原句|意见|看法|建议|想法|发言|说法|意思|态度|说的|观点)|'
    r'(?:前边|后边|开头|结尾|前面|后面|一开始|末尾|第一|最后|刚才|说错|停顿|磕巴|那个词|这几个字|每一个|每句).{0,12}(?:留着|留下|保留|要写|不要改|算上|算数|照样|不能动|不要动|别删|记着|别漏|别少|别变)|'
    r'(?:完整|全部|全都|一并|原样|整个|照着|一字|所有|不要漏|全部都|一句一句).{0,5}(?:摘抄|记下来|记下|写下|记录|存档|保存|照抄|照写|抄写|抄下|录下|放进去|留下)|'
    r'(?:我|我们|咱们|人家)(?:就|就是|偏偏|本来|只|原本)?(?:想要|要|喜欢|想用|选|坚持|特意用)(?:原来|之前|这个|这种|刚才|那个|先前|前面|最初).{0,6}(?:说法|表达|讲法|语气|版本|停顿|样子|感觉|用词|句式|调子)|'
    r'(?:[几哪]点|什么时间|去哪|哪里|在哪儿?|为什么|怎么办|你怎么|谁去|谁来|选哪个|多少钱|你觉得呢|你.{0,7}是[不吗]|你呢|行吗|是吗|对吗|可以不|可不可以|要不要|行不行|能不能|好不好|对不对|有没有|是不是|怎么做|麻烦问).{0,14}[，。,！!、]?[呃嗯]|'
    r'([一-鿿]{1,7})[，,]\1(?:才是|就算|当真|真的|绝对|特别|确实|就是|是不是|不是|千万|难道|怎么|[我你他她]们?怎么|应该说|肯定|一定|无论|不管)')

# Repeated names may coincide with monosyllabic grammar particles.
# Preserve focus after a repeated constituent even without a comma.
IDENTITY=re.compile(
    r'([一-鿿])\1(?:同学|老师|先生|女士|经理|师傅|主任|姐姐|弟弟|阿姨|妹妹|哥哥|叔叔|同事|小姐|小朋友|宝宝|宝贝|班长|负责|家的|妈妈|爸爸|来了|同事|他们家)|'
    r'(?:让|叫|通知|告诉|问问|喊|去找|希望|联系|联络|跟|由|给|喜欢|记住|提醒|这是|换|好像是|欢迎|谢谢|抱着|见到|带着|看见|找|姓|名字|我请|问过|送给|教|在等|听见|轮到)([一-鿿])\2|'
    r'([一-鿿]{1,7})(?:[，,](?:[呃嗯][，,]?)?)?\3(?:才是|真的|必须|千万|一定|确实|就是我|表示|也不|肯定|绝对|特别|不用|有关|到底|不许|是因为|很重要|本身|分明|并不是|坚决|只有|是指|自己就是|明明|决不能)|'
    r'(?:逐个|轮着|接连|依次|分开来|挨个|排好|排列|一个一个|慢慢地|分别|每次只|分清|一点点地|一个接一个|轮流|顺序|逐一|一个个来|地来|按次序)|'
    r'(?:重复|原意|学习他|学习她|一字|全记|口音|尤其是名字|不要落下|称呼|课文|同名|外号|同姓|叠字|姓氏|发音|声音|我答|搭话|连说|重音|再说一次)')

def veto(t):
    return (not isinstance(t,str) or not 7<=len(t)<=94 or
            any(z.search(t)for z in (IDENTITY,PERFORMANCE,PRESERVE,INTERROGATIVE,MENTION,CONDITION,NEGOTIATION,HISTORY,LITERAL,CONTRAST,DISTINCT,VERSIONS,
                                     revise19.SPEAKER,revise19.QUOTE,revise19.KEEP,projection19.BOUND,
                                     projection19.REFUSED,projection19.UNCERTAIN,FORBID)) or reported19.retain(t))


def predict(editor,t):
    label,roles=log_scores(editor.score('fluent',t))
    mode=int(label.argmax())
    return estimate(t,mode,np.exp(label[mode]),roles.argmax(1).tolist(),np.exp(roles.max(1)))


def hesitation(pre,old,pause,rest):
    """A leading or independent 嗯 can be a complete assertion."""
    if not re.fullmatch(r'呃{1,2}|嗯',old) or pause not in ('','，',','):return
    if not re.match('[一-鿿]{2,}',rest) or FILLER_RIGHT.match(rest) or TRAILING.match(rest):return
    if not pre:
        return old.startswith('呃')
    if not FILLER_LEFT.search(pre) or len(pre.rstrip('，,'))<2 or pre.endswith(('，呃','，嗯')):return
    if old=='嗯' and (pre.endswith(('，',',')) or pause or re.search('(?:说|讲|我|他|她|你|听|问|答|叫|回|声|好|对|[嘛么吗呢呀])$',pre)):return
    if pause and not pre.endswith(('，',',')):return
    return True


def echo(pre,old,pause,rest):
    """Edit only identical function words or an interrupted onset."""
    if not PAUSE.fullmatch(pause)or not 1<=len(old)<=10:return
    if not re.match('[一-鿿]{2,}',rest) or not re.fullmatch('[一-鿿]+',old):return
    if pre and pre[-1]in '呃嗯、':return
    token=PRONOUN.match(rest) or ECHO.match(rest)
    if not token:return
    word=token[0]
    tail=rest[len(word):]
    if not tail or TRAILING.match(tail) or not re.match('[一-鿿]',tail):return
    if old not in (word,word*2,word*3):
        if pause or len(word)<2 or old!=word[0]or not FRACTION.fullmatch(old):return
    if pre.endswith(word) or tail.startswith(word):return
    root=pre.rstrip('，,')
    if PRONOUN.match(word):
        # An argument of the previous verb cannot be removed. Even a
        # comma is ambiguous here, e.g. 交给他，他再带回来.
        if not SUBJECT.search(root):return
        if re.search(r'(?:看|给|帮|等|有|找|跟|交|送|借|告诉|问|对|是|还有|陪|陪着|拉|爱|着|让|通知|叫|认识|见到|要|讲|需要|相信|喊|说|跟着|由|请|陪同|轮到|换成|替|联系|介绍|到|选择|代表|关于|归|还是|管|反对|向|支持|惦记|接|记得|记住)$',root):return
        if re.match('(?:们?的[，。]|[和与跟]|自己自己|俩俩|们们|是谁|[对给看找帮等问]'+word+')',tail):return
        return True
    if word[0]in '这那' or word in ('就','也','都'):
        if word[0]in '这那' and re.search('(?:有|要|买|给|找|拿|看|说|是|带|去|从|打|吃|接|记|管|送|买了|要了|在|由|像|做|需要|留下|过去)$',root):return
        if pause or word in ('那','这') and re.match('个|些|边|种|里|样|就|么|天|时|是|年',tail):return
        if word.startswith('那') and len(old)==1 and len(word)>1:return
        if word in ('也','都','就')and (pre.endswith(('成','因','大','首','研','终','本','全','去','故','就','或','罢','得','神','古','新')) or re.match('业|职|学|读|任|市|城|会|是是',tail)):return
        if not SUBJECT.search(root) and not re.search(r'(?:我们|我|他|你|您|咱们|大家|你们|他们|这个|这|她|它|目前|现在|然后|确实|基本上|开始|就是|最近|觉得|当时|本来|可能|这边|那个|可以|其实|在|把|对|从|用|去|和|比如|因为|关于|通过|想|要|的|像|刚才|说|让|还有)$',root):return
    if word in ('然后','所以','而且','但是','因为','不过','其实','并且','目前','就是说','就是','基本上','对于','比如','比如说','关于','主要是','刚才'):
        if root.endswith(('天然','虽然','显然','不然','当然','一所','理所','公共场所','之所','认为是','原因','并非','是因','正是','那就','这就','刚刚','有人就','刚才','才能','关于')):return
        if word[0]in '然因所其并比目但刚主基关' and len(old)==1 and not SUBJECT.search(root):return
        if pause and re.match('了|呀|的[，。]|吧|吗|是的|才|之外|而已',tail):return
    return True


def apply(t,plan):
    if not plan.mode or plan.score<.9 or len(t)!=len(plan.tags):return
    roles=list(plan.groups)
    shape=''.join('KOCLRT'[z]for z,a,b in roles)
    if not re.fullmatch(r'K?OC?L(?:KOC?L)?K?',shape):return
    if ('LO'in shape or ('LKO'in shape)!=(plan.mode==4)):return
    counts=[0,0]
    intervals=[]
    for n,(kind,a,b) in enumerate(roles):
        if kind!=OUT:continue
        start,end=roles[n+1+int(roles[n+1][0]==CUE)][1:]
        pre,old,pause,rest=t[:a],t[a:b],t[b:start],t[start:]
        if not rest or len(rest)<3 or len(pre)+len(rest)<6:return
        # The retained onset must be explicitly labelled as replacement.
        if min(plan.confidence[a:min(end,start+1)])<.84:return
        if plan.mode==2:
            if not hesitation(pre,old,pause,rest):return
            counts[0]+=1
        else:
            if not echo(pre,old,pause,rest):return
            counts[1]+=1
        intervals.append((a,start,old+pause))
    y=render(t,plan.tags)
    if not y or len(y)<.69*len(t) or re.search('[，,]{2}|^[，,。！、]',y):return
    t0=y
    for a,b,z in intervals:t0=t0[:a]+z+t0[a:]
    if t0!=t:return
    return y,counts


def _single(editor,text,*,terms=(),context='',audit=None):
    from audio19 import allow_revision
    if audit and (not allow_revision(audit,{'spontaneous':1}) or
                  any(audit.get(k)for k in ('manual','gapReview','clockReview','timeReview'))):
        return text,dict(keepSpeaker=1)
    if (context and (IDENTITY.search(context) or PERFORMANCE.search(context) or LITERAL.search(context) or HISTORY.search(context) or
                     reported19.retain(context) or revise19.SPEAKER.search(context))):
        return text,dict(keepRecord=1)
    if isinstance(text,str) and (IDENTITY.search(text) or PERFORMANCE.search(text) or MENTION.search(text) or PRESERVE.search(text) or INTERROGATIVE.search(text)):
        return text,dict(keepRecord=1)
    if isinstance(text,str) and re.match('^呃+[的了着过啊吧呀]',text):
        return text,dict(keepRecord=1)
    y,meta=revise(editor,text)
    if term_change(text,y,terms):
        return text,dict(keepTerm=1)
    if (not isinstance(text,str) or 'fluent'not in editor.heads.text or
            any(meta.get(k) for k in ('verbatim','disputedIntent','reported','keepRecord','spokenTime')) or
            veto(y) or (y!=text and veto(text))):
        return y,meta
    if CANDIDATE.search(y):
        if y==text and terms is not None:
            import passageflow19,sys
            intro=passageflow19.opening(editor,y,context,terms,sys.modules[__name__])
            if intro:
                return intro,dict(meta,flowPreview=1,flowRepeat=1,flowFiller=0,flowOpening=1)
        # Retain complete plans, including plans that only edit a filler. A
        # fallback can select a safe sub-span of a complex interruption but
        # never reinterpret a previously accepted explicit correction.
        plan=predict(editor,y)
        change=apply(y,plan)
        if not change and not context and y==text:
            import selective19,sys
            change=selective19.select(y,plan,sys.modules[__name__])
            if not change:change=selective19.governed(y,plan,sys.modules[__name__])
        if change:
            s,(fill,dup)=change
            if not term_change(y,s,terms) and not term_change(text,s,terms):
                return s,dict(meta,flowPreview=1,flowRepeat=dup,flowFiller=fill)
            return y,dict(meta,keepTerm=1)
    return y,meta


def readable(editor,text,*,terms=(),context='',audit=None):
    y,meta=_single(editor,text,terms=terms,context=context,audit=audit)
    if (y==text and isinstance(text,str) and not context and 'fluent'in editor.heads.text
            and not any(meta.get(key) for key in ('verbatim','disputedIntent','reported',
                'reportedSpeech','keepSpeaker','keepRecord','keepTerm','spokenTime'))):
        import breath19,sys
        choice=breath19.select(editor,text,sys.modules[__name__])
        if choice and not term_change(text,choice[0],terms):return choice
    if (y!=text or not isinstance(text,str) or ('\n' not in text and len(text)<=94)
            or 'fluent' not in editor.heads.text or any(meta.get(key) for key in (
              'verbatim','disputedIntent','reported','reportedSpeech','keepSpeaker','keepTerm','spokenTime'))):
        return y,meta
    # A newline alone was sufficient to defer the single-turn parser.
    # Preserve other reasons to keep the record, including prior instructions.
    if meta.get('keepRecord') and '\n' not in text:return y,meta
    import passageflow19,sys
    result=passageflow19.project(editor,text,context,terms,sys.modules[__name__])
    return result or (y,meta)

