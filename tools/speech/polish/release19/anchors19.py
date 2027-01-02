"""Independent support for an otherwise broken link between two clauses.

Only a specific, unique noun that the main context model has already
located is eligible. The donor clause cannot be seen when the sentence
ending is scored. A coherent short form is grounds to keep the original.
"""
import re
import numpy as np

STOP = re.compile(
    r'你|我|他|她|您|某|叫|这是|还要|总共|都能|都要|各|别人|谁的|是个|本来|原先|一般|'
    r'两[个种边]|含义|翻译|释义|听起来|地址|街道|路[口名段线]|信号灯|路线图|证件|交通|过马路|'
    r'身份|法律|授权|字样|图书馆|简称|对比|别的|一[个间家座]|代号|编号|登录|病|急救|医保|'
    r'保单|保险|存款|首付|付款|套餐费|金额|费用|价格|订购|升值|财务|发票|交易|签[收名署字]|'
    r'安全|手术|治疗|危险|距离|公里|小区|站台|车[辆库站牌]|厂[商家]|公[司里]|校[门长区]|省|'
    r'手续|运行|重置|谁说|办理|病历|电源|电压|电线|燃气|警报|消防|诊所|口腔|支票|支付|商标|'
    r'公司|货款|租金|上课|学校|东门|西门|新区|合同|批号|签约|验证|工厂|抢救|急诊|账户')
CATEGORIES = re.compile(
    r'[馆楼校厂室厅村巷区镇街店市路园站城院局队社组居门车]|^(?:各种|普通|家用|常用|多数|别的|附近|周围|朋友)|'
    r'公园里|住宅|地铁|车站|汽车|小学|会议室|酒店|民宿|宾馆|机场|旅店|广场|银行|法院|小学|大学|中学')
SENSITIVE = re.compile(r'^(?:是|叫|还有别|一般|经常|常见|都|另|同时|也|还得|怎么写|两)|哪条|谁家|每一|'
                       r'可以换|也能|另外|选[哪什]|一共|应该|是什么|其他|再来|另一|哪个|分别|价[格钱]|贵|便宜')


def suffix_scores(model,name,ending):
    from windows19 import window
    text=name+ending
    if not 4<=len(text)<=56:
        return
    row=model.encode(text)
    begin=len(name)+1
    width=min(len(ending),8)
    if min(row[begin:begin+width])<5:
        return
    probes=[]
    for t in range(begin,begin+width):
        v=row.copy()
        v[t]=4
        probes.append(v)
    z,_=window(model,probes,begin,begin+width)
    out=[]
    for j in range(width):
        y=z[j,j].astype(np.float64)
        out.append(float(y[row[begin+j]]-np.logaddexp.reduce(y)))
    return out


def validate(editor,raw,previous,short,full,at,missing,ending,conf,scores,gain):
    if (not 5<=len(full)<=13 or not 3<=len(short)<=6 or not 2<=len(missing)<=8
            or not 2<=at<=4 or not 1<=len(short)-at<=2 or not 3<=len(ending)<=15
            or len(raw)>72 or raw.count(short)!=1 or raw.count(full)!=1
            or conf<.9996 or STOP.search(short+full+ending)
            or CATEGORIES.search(short) or SENSITIVE.search(ending)
            or re.search(r'听见|另外|顺便|分[别开]|[谁您]|应该|还是说|是不是|可能|选项|我觉得|说[成的]|内容|提起|后来|又去|第[一二三]个',raw)
            or re.search(r'[不否无未非别]|[零一二三四五六七八九十百千万]',missing)
            or (not previous.endswith(full) and not previous.startswith(full)
                and not re.fullmatch(r'(?:了|[很太挺真有不差特好][一-鿿]{0,5})',previous.split(full)[-1]))):
        return False
    if (editor.index.words.get(short,0) or min(scores[2]-scores[0],scores[3]-scores[1])<.12
            or gain<6 or min(scores[:2])>-5):
        return False
    # A broken junction on both sides and agreement in what follows, or
    # a much wider independent margin on the actual following predicate.
    dual = gain>=8 and max(scores[:2])<-4
    if not dual and (gain<7 or max(scores[2:])>-.9):
        return False
    model=editor.semantic.load()
    a=suffix_scores(model,short,ending)
    b=suffix_scores(model,full,ending)
    if not a or not b:
        return False
    diff=np.subtract(b,a)
    if not np.isfinite(diff).all() or min(diff)<-1.2:
        return False
    return bool((dual and sum(diff)>2.4 and max(diff)>1.4)
                or (sum(diff)>6 and sum(t>1.5 for t in diff)>=2))

# A two-character modifier left on its own can itself be an everyday
# noun. Never expand it solely because the previous clause repeated it.
OBJECT = re.compile(
    r'(?:垫|帘|架|杯|柜|盒|罩|套|包|筐|桶|篮|袋|枕|瓶|瓶盖|坐垫|手套|袜子|围裙|'
    r'使用说明书|图鉴|图册|词典|手册|指南|练习册|参考书|插图本|图集|纪念册|笔记本|'
    r'书桌|座椅|沙发|衣柜|背包|鞋子|雨伞|夹克|外套|裙子|衬衫|相机|耳机|键盘|玩具|'
    r'工具箱|文件夹|水壶|推车|画册|乐谱|插画书|故事书|充电器|显示器|净水器|保温杯|'
    r'鼠标|毛巾|储物箱|滤网|投影仪|洗衣机|健身器|支架|风扇|录音笔|手电筒|书签)$')
MODIFIER = re.compile(
    r'(?:一|这|那|本|个|有|的|了|是|叫|用|要|想|来|说|好|很|去|看|拿|吗|呢|你|她|他|我|'
    r'也|再|给|吧|大概|买|每|能|会|啥|谁|叫|或|但|可|旧|又|应该|因为|已经|两|得|什么|然后|和|跟|换|变)')
ORIGIN = re.compile(
    r'(?:用过|用上|换了|找了|借了|买了|买的|买过|刚拿到|买到|找到|带了|看到|拿了|拿到|收到|'
    r'试试|试了|要买|想买|找找|找一下|看看|想看|喜欢|试穿|选了|摆了|看完|拍了|摆着|'
    r'[一这那几]?(?:套|个|本|册|张|把|台|只|件|款|条|副|床|顶|块|双|部|卷))$')
PROPERTY = re.compile(
    r'^(?:(?:能|可以|可不可以|能不能|怎么|要不要|好不好)(?:用水|放进|拆|装|折|收|调|擦|水洗|机洗|'
    r'清洗|洗|烘|晒|换|放下|收起|折叠|打开)|(?:里|里面|上|上面)(?:带|有|写|印|能放)|'
    r'的(?:拉链|背带|带子|肩带|盖子|开关|底座|电池|镜头|按键|目录|插图|封面|边角|尺寸|重量|'
    r'袖子|袖口|弹性|手柄|滤芯|按钮|接口|包装|声音|音量|屏幕|配件|插口|封底|领口|面料|容量))')
VETO = re.compile(r'简称|缩写|原话|用词|另[有一]|演示|关掉|不许|必须|别|没|从前|当时|名叫|以前|'
                  r'算了|照片|很多|类似|那[种款]|所有|同类|这个词|每[个件]|也要|意思是|插电|'
                  r'开电|童话|讲故事|怎么做|洗衣粉|就叫|相比|[第零二三四五六七八九十百千万两]|'
                  r'一般|通常|习惯|平时|另外|还有|有的|工业|应该|维修|电源|发票|亲戚|'
                  r'[东西南北]边|货品|清单|两个|建议|谁的|公司|登记|翻译|专门|弄错|漏掉|不对|短语|称呼|用法')


# Exclude attributions, quoted wording, negative directions, changes of
# owner or topic, and cases where a product can refer to the short form.
REPORT = re.compile(r'不|否|没|谁|怎么会|自行|自己|故意|原本|放弃|拒绝|给|问[过了]?|退[回货了掉换]|取消|退订|'
                    r'别|说|听|讲|举例|传闻|并非|似乎|好像|可能|看样子|据|怀疑|仅|只|要是|如果|但是|'
                    r'建议|更正|其实|本来|应该|未|重新|已经有|为准|[他她你您它]|不要|哪一|倒是|还想|备注|'
                    r'只是|而且|也想|愿意|正好|有家|名字|称作|意思|想象|属于|误以为|当作|称呼|比较|无关')
PRODUCT = re.compile(r'手机|耳机|键盘|眼镜|相机|衣服|皮包|皮鞋|皮革|羊[绒毛]|棉麻|丝绸|衬衫|裤子|童装|面料|'
                     r'窗帘|书包|椅子|桌子|杯子|灯泡|电脑|茶叶|水壶|玩具|平板|音响|唱片|风扇|台灯|冰箱|'
                     r'钢琴|吉他|乐器|汽车|设备|电池|镜头|棉被|头盔|皮具|家电|背包|箱子|手表|书籍|油画|'
                     r'食物|食品|饮料|游戏|电影|电视|照片|图片|摄影|小孩|孩子|小猫|小狗|宠物|医生|作业')


def clipped(editor,parts,unsafe):
    seq,src,dst,shift=parts
    if (not 12<=len(seq)<=65 or not 5<=len(dst[0])<=17 or len(src[0])>32
            or not re.fullmatch(r'[一-鿿]+[。！？!?][一-鿿]+[。！？!?]?',seq)
            or VETO.search(seq) or re.search('对比|这个词',seq)):
        return
    short=dst[0][:2]
    ending=dst[0][2:]
    if (src[0].count(short)!=1 or seq.count(short)!=2 or not PROPERTY.match(ending)
            or MODIFIER.search(short) or SENSITIVE.search(ending) or CATEGORIES.search(short)):
        return
    i=src[0].index(short)
    lead=src[0][:i]
    if (not ORIGIN.search(lead) or REPORT.search(lead) or PRODUCT.search(short)
            or OBJECT.search(short) or short in ('自行','自己','上次','今天','刚才','现在','明天','当时','某种','其中')
            or re.search(r'不[是要许]|不行|别|没|何必|[并所应该勿未]|还得|只能|不敢|买|选|推荐|比起|别家|另外',ending)):
        return
    full=src[0][i:]
    # A final sentence particle outside a complete noun belongs to the
    # source only. For an unclear object boundary there is no proposal.
    if full[-1:] in ('吗','呢','吧','啊','呀'):
        full=full[:-1]
    part=full[len(short):]
    if (not 3<=len(part)<=8 or not OBJECT.search(full)
            or MODIFIER.search(part) or unsafe.search(full) or STOP.search(full+ending)
            or ending[0] in part or part in dst[0] or len(set(part))<3
            or any(short[-j:] in part for j in (1,2))):
        return
    model=editor.semantic.load()
    base=suffix_scores(model,short,ending)
    long=suffix_scores(model,full,ending)
    head=suffix_scores(model,part,ending)
    if not base or not long or not head:
        return
    a=np.subtract(long,base)
    b=np.subtract(head,base)
    if (not np.isfinite([a,b]).all() or a.sum()<8 or b.sum()<5 or min(a)<-1.2
            or max(a)<3 or sum(a>1.2)<2 or sum((a>1.2)&(b>1.0))<2
            or max(abs(a-b))>6.5):
        return
    return dst.start()-shift,short,full,src.start()+i
