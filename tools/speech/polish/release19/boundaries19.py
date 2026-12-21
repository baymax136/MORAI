"""Shared refusal tests for proposed restart edits. Pure functions only."""
import re

# A signal can appear after a superficially confident final choice.
# It must protect earlier words even if both taggers agree.
DECISION = re.compile(
    r'作废|撤[回销]|不算|先不|别算|别定|别安排|停一下|慢着|不对劲|没定|没确认|未定|待定|恐怕|尚未|不确定|不一定是|'
    r'犹豫|不肯定|没[有]?(?:决定|敲定|想好|想清楚)|未(?:确认|决定)|等(?:等看|通知|回复|批准|我问|消息|答复)|'
    r'(?:[还再要需]得?|先)核实|商量|讨论一下|考虑|征求|意见而已|换回来|改回|缓缓|搁[浅置]|暂停|收回|取消|反悔|说反|看情况|再决定|再确认|再想|作[数准]|'
    r'前[头面边]的?.{0,6}(?:有效|也算|还要|照旧|照用|算数)|有变化|如果|前提|要还[是想]|不想|做不到|假[如设]|除非|只要|要是|万一|不然|否则|'
    r'其中一|方案之|在比较|问问而已|只是问|只是想问|能不能|行不行|可不可以|好不好|对不对|是不是|谁来|为什么|'
    r'[，,。](?:谁先|第[一二三]|[有哪]一个|哪[个种份]|后面那句|先采用)|'
    r'还[需得要]|原方案|备选|非最终|都没|待[审查]|再议|存疑|等[一会]下再|[，,。]算了吧[。！!，,]?$')
SEPARATE = re.compile(
    r'先后|两[家处边批次样项]|两地|各(?:自|家|留|算|占|要|个|班|组|批|人)|轮(?:流|到|班)|按顺序|依次|'
    r'每(?:批|家|人|次)|[三四五]家|[二三四五]个?(?:小?组|答案|人[的说一]|部分)|一个人一|另一|另外|混为|分别|'
    r'各算|总数|总量|预估|预算|小计|某个|提议|方案都|[老小]的那[个份]|上次的|这次的和|另一[次个]|连同|加上昨天')
CITATION = re.compile(
    r'比方|举例|示范|复述|朗读|重读|表演给|学.{0,4}(?:说|讲|读|念)|模仿|再念|念的|念两遍|跟读|台词|口令|'
    r'证词|照着|原样|如实|口误|完整|保留|全记|重复|别删|[一每]个?(?:句|词|字).{0,12}(?:写|抄|记|录|算)|'
    r'别人说|建议|.{1}(?:刚才|刚刚|曾经)?(?:问的|说的|讲的|说过|问我|讲过|回答的)|'
    r'(?:老师|园长|同学|领导|老板|经理|经理人|主任|客户|同事|先生|女士|女士们|大家|[他她您你]们?)'
    r'(?:是|当时|平时|也|又|刚才|刚刚|曾经)?(?:问|说|讲|提议|宣布|认为|想法|意见|答复)|'
    r'说.{0,4}都记|给我留着|给我改|字面|原[文话稿句]|照录|朗诵|[“”‘’「」『』【】《》"：:\r\n\t]')
STAKE = re.compile(
    r'收据|票据|发票|汇款|账|结算|借条|运费|审批|费用|财务|保密|证据|口供|签[字名收]|凭证|'
    r'授权|转给|支付|密码|验证码|银行|实名|合同|开票|删除|停机|开锁|门禁|门牌|证件|指令|工单|编号|'
    r'寄给|快递|邮寄|收货|地址|姓名|车牌|身份证|安全|事故|风险警告|药|剂量|服用|治疗|医疗|急救|过敏|'
    r'处罚|赔偿|公章|仪表读数|电压|转款|毫[克升]|伤亡|定金|转数|钱|单价|[一二两三四五六七八九十百千万\d](?:元|角钱|千克|克|升|吨|斤|公斤|块钱)')
LATCHES = ('manual','important','accepted','presence','overlap','hiddenSpeech','incompleteCheck',
           'pairedReview','gapReview','clockReview','timeReview','humanReview','keepSpeaker')


# One clause can contain the entire proposed numeric repair. A late
# reversal or a separate allocation still applies across the punctuation.
ABANDONED = re.compile(r'改回|用回|回到原|还(是|按)用原|前[面头]的?(?:也算|不变|还算|还要)|'
                       r'先别定|还没定|另说|暂时[不别]|待确认|撤回|没想好|取消刚才|都不算|均作废|后面那句也不对')
COUNT = re.compile(r'[一二三四五六七八九两十百千零〇0-9]+(?:个|名|位|人|组|班|级|队|楼|场|页|号|线|期|'
                   r'册|节|年级|层|排|项|种|届|第|等奖|部门|份|类|条|列|次|批|套|盒|箱|段|天|小时|分钟|米|点|桌|章|张)')


def conditional(text, proposal):
    if len(proposal)>=len(text):
        return False
    pos = next((i for i,c in enumerate(proposal) if c!=text[i]),len(proposal))
    edge = re.search(r'[，,。！？；;!?\n]', text[pos:])
    if not edge:
        return False
    index = pos+edge.end()
    suffix = text[index:]
    if not suffix or not proposal.endswith(suffix):
        return False
    if ABANDONED.search(suffix):
        return True
    clause = re.split(r'[，,。！？；;!?\n]',text[:index-1])[-1]
    return (len(COUNT.findall(clause))>=2 and COUNT.findall(text)!=COUNT.findall(proposal)
            and hold(suffix))


def hold(text):
    return any(pattern.search(text) for pattern in (DECISION, SEPARATE, CITATION, STAKE))


def reserved(audit):
    return audit and any(audit.get(k) for k in LATCHES)


def refuse(result,text):
    if text==result[0] or not isinstance(text,str) or len(text)>480:
        return result
    if any(v and 'fallback' in k.lower() for k,v in result[1].items()):
        return result
    return text,dict(keepRecord=1,revisionDeferred=1)
