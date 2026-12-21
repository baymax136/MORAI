"""Final validation of an optional edit against the complete utterance.

An older tagger may have seen only the first correction. A later condition,
a third value or a distinct owner must survive assembly of the new text.
Nothing here runs in verbatim dictation.
"""
import re
import boundaries19 as guards
from decide import RevisionFilter as Filter


STOP = re.compile(
    r'(?:前面|上面|刚才|刚刚|之前|我刚|这几|刚说|刚说的|刚讲的|那些).{0,12}(?:都|全|一概|统统|一起|全部)?'
    r'(?:作废|算了吧|撤销|不算|不要了|取消|收回|当我没说)|'
    r'(?:两[个种次]|全[部都]|都|一律|通通|统统)(?:先|暂时|给我)?(?:取消|作废|撤销|撤回|不算|不订|不要|别定)|'
    r'还[没未](?:有)?(?:敲定|核实|确认|想好)|没拿定主意|暂时未定|先别(?:办|改|定|订|记|算|急)|'
    r'等(?:我|他|她|领导|老板|经理|大家|通知|回复|批准|消息)(?:先|再)?(?:看|查|想|核|决定|确认|回答|回话|说|商量)|'
    r'(?:让|等|还是|先)?我(?:想|得|要|还是|还得)?再(?:看|确认|核对|考虑|想|查|找|问|听|算|研究|商量|检查)|'
    r'(?:还[要得需]|有待|尚[需待未]|待会儿?|过会儿?).{0,10}(?:商量|核实|核对|查证|征求|确认|讨论|请示|定夺|决定)|'
    r'(?:要|还得|再)(?:商量|考虑|斟酌)一下|还说不准|待核实|待确认|取决于|不敢确定|没准|暂时不要')
LATER = re.compile(
    r'(?:如果|除非|要是|前提是|只要|假如|假设|倘若|万一|还是得看|还得看|得看|那要看|那得看|还要看|'
    r'等.{1,8}确认了再|前提条件|还要(?:经|等)|(?:能|可)不能.{1,6}还不|我也不确定)')
CONDITION = re.compile(r'的话|[才再]行|同意|许可|批准|通过|审核|确定|答应|有空|赶得上|来得及|没问题|行得通|允许|成的话')
MEASURE = re.compile(r'(?:\d+|[零〇一二两三四五六七八九十百千万]+)(?:个|件|名|份|张|袋|桌|杯|条|箱|包|双|位|人|本|角|元|瓶|盒|套|页|点|周|号|天|分钟)')
DATE = re.compile(r'(?:下下?|上上?|本|这)?(?:周|星期|礼拜)[一二三四五六日天1-7]')
OWNER = re.compile(r'(?:第?[0123456789零一二两三四五六七八九十]{1,3}号(?:桌|店|车|窗|线|楼|组|厅|房|队|柜|机|窗口|包间|站台|通道|箱|座|床)|'
                   r'第[一二三四五六七八九十\d]{1,3}(?:桌|组|队|场|节课?|个班|间房|位顾客|家店|辆车|个窗口))')
NOISE = re.compile(r'^(?:啊|嗯|呃|噢|诶|唉|哦|哎|那个|这个){1,2}')
CORRECT = re.compile(r'(?:不对|算了|等一下|等等|不是|记错|说错|弄错|搞错|口误|改[为成到按])')
APPROX = re.compile(r'大约|约莫|大概|差不多|估计|好像|可能是|也许|或许|暂定|不确定|左右|好像是|疑似')
RISK = re.compile(r'名字|口号|口令|台词|一句话|念一遍|照抄|保留|别改|复述|转述|照[着抄念]|原[文句话样稿]|'
                  r'据说|有人说|[你他她您](?:们)?(?:刚才|当时|之前|曾经)?(?:也)?(?:说|问|讲|提到|回答|建议)|'
                  r'例[句子]|示例|范例|比方|非改口|(?:不是|没[有在]?|别当|不算|并非)(?:一次|在|我)?(?:改口|口误|说错|口吃|重复)|'
                  r'引语|模仿|比如|举例|扮演|故意|强调|[：:《》【】“”‘’「」\n\r\t]|[a-zA-Z@+=/\\#]|'
                  r'他人|同时|两者|都[想可以能要]|分别|各自|另[一外]|顺序|先后|然后再(?!一个就是)|前者|后者|'
                  r'不要|没[有想]|不想|不要改|不是说|不可以|怎么说|是不是|你觉得|能否|可能|好像|待定')
FINAL = re.compile(r'(?:确定|最终|确认|最后|决定|就(?:按|定|要)|直接)(?:是|定|按|用|在|去|买|改|要|拿)?')


def safe(text, context='', terms=(), audit=None):
    return (isinstance(text, str) and 5<=len(text)<=112 and not context and not terms
            and not guards.reserved(audit) and not Filter.literal(text)
            and not guards.STAKE.search(text) and not RISK.search(text)
            and not Filter.separate.search(text)
            and not re.search(r'绝密|钥匙|身份证|银行|病|诊断|用药|伤亡|事故|密码|协议|安全|重要通知|数字签名|账号|帐号|姓名|'
                              r'法[律规]|合同|诉讼|遗产|刑事|收件|发货|手机号|报销|保密|罚款|利率|工资|债|'
                              r'商标|交通灯|题目|试题|改错题|书名|词典|讲解|诗歌|角色|造句|方言|重复|强调|正反例',text))


def partial(text, out):
    """Return a reason when an abbreviated reading loses a later qualification."""
    if text==out:
        return
    for seq in ('吧吧','呢呢','了了','的的','会会会','一下下下','呀呀','个个个','要要要'):
        if seq in out and seq not in text:
            return 'doubleEnding'
    # Only a withdrawal that was left outside the edit can invalidate it.
    # An intervening cancellation followed by a replacement is independent.
    for m in STOP.finditer(text):
        if not CORRECT.search(text[:m.start()]) or m.start()<3:
            continue
        rest = text[m.end():].strip('，,。！! ')
        if not rest or not re.search(r'(?:^|[，,。])(?:最终|确定|确认|最后|确实|直接|现在确定|还是用|改成)',rest):
            return 'pending'
    for m in LATER.finditer(text):
        before = text[:m.start()]
        after = text[m.start():]
        if (CORRECT.search(before) and len(before)>=5 and CONDITION.search(after)
                and (DATE.search(before) or MEASURE.search(before) or after.startswith(('前提','除非','取决')))):
            return 'conditional'
    owners = set(OWNER.findall(text))
    if (len(owners)>1 and any(k not in out for k in owners)
            and any(text.count(k)>1 and k not in out for k in owners)
            and any(re.match('(?:要|用|拿|选|点|喝|安排|订|负责|给|送|换|取|做|吃|放|发|上|改)',text[m.end():]) for m in OWNER.finditer(text))):
        return 'owner'
    for action in re.finditer(r'(?:^|[，,。])([一-鿿]{2,7})改(?:到|在|为|成|由|用)([一-鿿]{2,10})',text):
        subject = action[1]
        if text[:action.start()].count(subject)==1 and subject not in out:
            return 'lostSubject'
    when = DATE.findall(text)
    if (len(set(when))>=3 and len(when)==3 and CORRECT.search(text)
            and re.search('我.{0,4}(?:查|看|核实|核对|确认).{0,6}[，,。](?:确定|确认)?是',text)
            and (when[-1] not in out or when[1] in out)):
        return 'partialDate'
    if re.match(r'^(?:[这那](?:一|两|几)?[份件个项次本张套类批段场])由',text) and out.startswith('改由'):
        return 'detached'
    if re.search('[，,。][。！?？]',out) and not re.search('[，,。][。！?？]',text):
        return 'emptyClause'


def validate(text, result):
    value, log = result
    if (value==text or not isinstance(text,str) or not isinstance(value,str) or len(text)>480
            or any(v for k,v in log.items() if 'fallback' in k.lower())):
        return result
    bad = partial(text, value)
    if bad:
        return text,dict(keepRecord=1,revisionDeferred=1,**{'revisionHold_'+bad:1})
    return result

