"""Find an unfinished constituent followed immediately by a complete copy.

These operations only cut a repeated string and its hesitation. In particular,
no object, verb, polarity, number or time can migrate across a clause.
"""
import re

_BOUND = re.compile(
    r'(?:然后|所以|不过|但是|因为|那么|还有|那|目前|其实|现在|这次|昨天|当时|以前|刚才|总之|接下来)?'
    r'(?:(?:[我你他她您它]们?|咱们|大家|对方|各位|咱|这边|那边|我这边|咱这边|每[天次回]|[这那]时候|这种情况|麻烦[你您]|请[你您]?)'
    r'(?:自己|这边儿?|最近|还是|可能|已经|当时|也|先|再|来|都|正好|之前|以前|刚才|刚刚|现在|还|打算|经常|主要|一定|其实){0,2}'
    r'(?:把|给|在|是|就|有|想|要|要是|如果|还是|应该|会|从|向|到|和|跟|让|对于|之前|为了|计划|正在|打算把)|'
    r'(?:[这那]个|[这那]些|[这那]种|[这那]件事|[这那]件事情|[这那]个问题|[这那]个事情|[这那]几点|[这那]一点|[这那]一块|[这那]一方面|关于这个|目前来说|刚开始的时候))')
_LOCATION = re.compile(r'(?:[一-鿿]{2,5})(?:那边儿?|这边儿?|旁边|里面|外面|那儿|这里|那里)')
_VERB = re.compile(r'(?:看|问|想|等|讲|走|玩|做|学|住|唱|跑|读|写|待|坐|睡|听|打|聊|说|试|找|吃|看过|休息|工作|处理|研究|准备|讨论)了')
_DURATION = re.compile(r'(?:(?:大概|整整|差不多|将近|快|足足|约|大约|不到|也就|起码|至少|超过|最多))?[一二两三四五六七八九十几\d]+[来多]?(?:个|个半)?(?:秒|分钟|小时|天|周|星期|月|年|钟头|礼拜)')
_ITEM = re.compile(r'(?:买|找|给|提|拿|提到|发|做|订|选|带|接|来|讲|加|卖|说|收|交|写|看|读|开|挑|碰到|见到|联系|收到|增加|准备)了(?:一个|一份|一封|一条|一件|一本|一张|一台|一家|一种|一批|一次|一笔|一些|几个|这么个)')
_PART = re.compile(r'(?:其实|目前|当时|以前|那会儿|就是|还有|对于|那个|现在|这个|这个时候|关于|但是|那么|可能|刚才|刚刚|所以|然后|接下来|对了|请问|我觉得|我认为|我想说|那么对|还有就是)')
_DANGER = re.compile(r'前面|后面那句|前面那句|保留|不要|照旧|顺序|各自|两个(?:选择|选项|词|意思|版本)|分开|一样重要|都要|都得|停顿|对话|读作|怎么读|下一句|上句|强调|故意|算数|各算|一共|加起来|总共|一个个|连着|呼应|回应|再说[一两]|说两|原句|一句|量词|确认一下|逐字|每句话|照实|按顺序|算了|要记|要写|别漏|别省|重复|不能改|听写|教你|朗读|叫做|接龙|模仿|引用|练习|我说[的过]|他也|每一处|不同|后者|前者|[；;、“”‘’「」【】]')
_NO = re.compile(r'(?:还是|就[是要]|也|的[，。]|啊|嗯|呃|哦|光|都|才|必须|当然|已经|仅|只|一定|真的|真是|很重要|就是|是指|甚至|又|应该|确实|肯定|其实|难道|怎么|不[是对行]|为什么|终于|不[想要]|别|莫非|本身|相同|读起来|千万|作为|再来|强调|这个词|那两个字|指的是|了[。！，])')
_COPY = re.compile(r'(?=([一-鿿]{2,13})([，,](?:呃{1,2}[，,])?)\1([一-鿿]{2,}))')


def onset(t):
    if len(t)>56 or t.count('。')>1 or len(re.findall('[，,]',t))>2 or _DANGER.search(t) or '，' not in t and ',' not in t:
        return
    found = set()
    for m in _COPY.finditer(t):
        left,old,pause,right = t[:m.start()],m[1],m[2],m[3]
        if re.search('好了|好了再|就行|确实|真的|特别|还应该|还需要|还得|非得|才算|[不没]是|必须|一直|一遍|一会儿|尽量|应该说|我也|肯定',right):
            continue
        # An adverb alone is often an emphatic restart. A following
        # pronoun or separate speaker's clause makes the boundary ambiguous.
        if ('呃' not in pause and (old.endswith(('就','都','也','应该','还是'))
                or re.match(r'自己|各自|亲自|一个人|单独|别人|大家|全都|务必|千万',right)
                or re.search('[，,](?:[我你他她您咱]们?|大家|对方)(?:来|会|先|就|再|要|能|也|负责|自己)',t[m.end(3):]))):
            continue
        if old in left or old in right or t.count(old)!=2 or _NO.match(right):
            continue
        # Only the first fragment may be unfinished. Preserve the subject of
        # a previous clause when it reappears as a separate argument.
        if (not left or _PART.fullmatch(left)) and _BOUND.fullmatch(old):
            if len(old)==2 and not re.match('(?:问|请|把|跟|去|给|和|安排|说|看|先|确认|让|查|从|再|这|找|选|把|可以|要|做|有|换|帮|试|用|拿|应该|订|说|吃|整理|联系|过|提|补|就是|知道|听|起来|需要|推荐|告诉|买|今天|开始|事情|问题|项目|方案|情况)',right):
                continue
        elif not left and _LOCATION.fullmatch(old):
            if not re.match('(?:有|能|可以|正在|还[有能在]|今天|明天|现在|就是|放着|已经|提供|暂时|没[有开])',right):
                continue
        elif left and re.fullmatch('[一-鿿]{1,14}',left):
            if re.search('听|讲|问|叫|说|喊|念|告诉|让|觉得|^给|要求|先|再|和|跟|每|各|又|第|另|还|都|多|一人|一次',left):
                continue
            if _VERB.fullmatch(old) and _DURATION.match(right):
                pass
            elif _ITEM.fullmatch(old) and '呃' in pause:
                if re.match('^(?:[一二三四五六七八九十零两]|第|另|给|再|共|多|少|新[的旧]|也)',right):
                    continue
            else:
                continue
        else:
            continue
        found.add(left+t[m.start()+len(old+pause):])
    if len(found)==1:
        return found.pop()

# A second reading of a digit fragment with a unit. Require a hesitation,
# identical onset and the completed measurement. Preserve all numbers in
# ranges, lists, item identifiers, calculations and high-consequence uses.
_N = r'[一二三四五六七八九十百千万零两〇]'
_NUMBER = re.compile(
    r'(?<![第编号负加减和及占率年月周日点在个份件名桌计钱\d一二三四五六七八九十百千万零两〇])'
    r'(?P<word>'+_N+r'{2,4})呃{1,2}[，,]?(?P=word)(?:[十百千万]'+_N+r'{0,3}|[零一二三四五六七八九]{1,2})'
    r'(?:个|份|名|件|只|家|本|台|包|人|层|条|位|张|页|桌|支|次)(?:[一-鿿]{0,6}[。！!，,]|$)')
_NUMBER_RISK = re.compile(r'[、?？\d]|共计|分别|各|另外|号码|第[一二三四五六七八九十几]|密码|[点年月日时分秒]|读|说了|核对|大写|小写|计算|一遍|合计|总共|编号|顺序|前面|后面|之前|更正|改变|重新|加上|或者|从.{1,5}到|也要|乘以|除以|[倍率价钱块米斤克元角度]|不是|不对|数字|费用|计数|加起来')
_MONTH = re.compile(r'(?P<old>(?P<dir>上|下)(?:个?月|周|星期|礼拜))呃[，,]?(?P=dir)(?P=old)(?P<pred>[一-鿿]{2,6}?)(?:了)?(?P<n>[一二三四五六七八九十百零两\d]{1,5})(?P<unit>[台家个份名件只本单位次套间条支箱张])')


def fragment(t):
    if not re.search('呃',t) or _DANGER.search(t) or re.search('算错|写错|念错|读错|说错|说的是|我刚|[?？]',t):
        return
    nums=list(_NUMBER.finditer(t))
    if len(nums)==1:
        m=nums[0]
        if not _NUMBER_RISK.search(t[max(0,m.start()-10):]) and not re.search('报数|数字|号码|编号|顺序|数数|念|写|各|分别|一共|算一下|怎么算|举例|确认|对照',t):
            if re.search('(?:有|选出|选出来|出来|需要|得|买|准备|拿|提供|收到|是|了|卖|确定|安排|大约|约|差不多|左右|大概|定|想要|要)$',t[:m.start()]):
                return t[:m.start()]+t[m.end('word'):].lstrip('呃，,')
    periods=list(_MONTH.finditer(t))
    if len(periods)==1 and not re.search('之前|还是|一共|加起来|两个|合计|各|一共|不对|[、；]',t):
        m=periods[0]
        if re.search("不是",t[max(m.start()-6,0):m.end()+12]) or len(m['pred'])>4 or re.search('没|不|也|和|及|从|与|到|都|至|各|共|同|第',m['pred']):
            return
        left=t[:m.start()]
        rest=t[m.end():]
        if (not re.search('(?:^|[，,。]|[嗯呃]|就是|这个|咱们|他们|我们|我|这边)$',left)
                or not re.match('[，,](?:现在|然后)?(?:咱们|他们|我们|我|这边)?'+m['old']+m['pred']+'了?[一二三四五六七八九十百零两\\d]{1,5}'+m['unit'],rest)):
            return
        return left+t[m.end('old')+1:].lstrip('，,')


