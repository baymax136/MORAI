"""Cross-check local neural boundaries against roles shared across alternatives."""
import re

DIV=r'[，,。；; ]'
CUT=re.compile(DIV+'+')
FILL='哦呃哎唉啊唔嗯诶欸哎呀噢'
REPORTED=re.compile(r'(?:老师|队长|主持人|同事|店员|家长|客服|大夫|医生|服务员|老板|售货员|工作人员|顾客|经理|领导|师傅|'
                    r'姐姐|哥哥|弟弟|妹妹|爸爸|妈妈|家人|同学|朋友|甲方|乙方|甲|乙|丙|丁|[小老阿][一-鿿]|他|她|你|您|他们|她们|对方|有人|别人|人家|大家)'
                    r'(?:当时|以前|昨天|原来|之前|刚刚|刚才|又|自己|还|先|后来|刚|本来|也|跟我|对我|在场)?'
                    r'(?:说|讲|转述|复述|念|回答|补充|反驳|表示|告诉我|建议|提醒我|强调|纠正)|'
                    r'说.{0,18}[，,。;；].{1,8}(?:说|回答|纠正|反驳)(?!错|反|混|岔|漏|多|少|清|明)|'
                    r'听(?:别人|人家|家人|他们|她们|你|他|她)[一-鿿]{0,6}说|对[我你他她]说|说[，,。；;][^，,。；;]{0,4}(?:不对|等等)|别人.{0,5}原话|两[个位]人说(?!反|错|颠倒)|'
                    r'第二个人|另一个人|一个人说|两句对话|他们的对话|问他|问她|问我|念一遍|说法不同|转告我|'
                    r'看情况|我也不知道|弄清楚再|自己决定|都能用|全都行|同时要|你定吧|没商量好|还要确认|再问问|先留着|看心情')
SEND=re.compile(r'抄送|收件|发给|发送|发到|转给|转交|寄给|引荐给|传给|汇给|联络|联系(?!表|人|方式)')
HAZARD=re.compile(r'验证码|账[户号]|账单|口令|密码|收款|转账|结算|病历|金额|银行卡|剂量|身份证|紧急|手机号|门牌号|地址|贷款|汇款|'
                  r'人民币|退[费款]|付款|定金|报价|医疗|合同|支付|授权|删除|提交|签署|门禁|网银|车牌|预付|撤销|解锁|服药|用药|药量|药品|吃药|毫克|'
                  r'隐私|不外传|禁止|不得|不能|必须|[零〇一二三四五六七八九\d]{5,}|[零一二三四五六七八九十百千万两\d]+[块元]|[@#\\￥$%]')
CONTACT=re.compile(r'邮件|邮箱|微信|私信|手机|群里|群聊|工作群|相册|家里|群组|会计|店长|制片人|编辑|剪辑师|主持人|助理|前台|技术部|'
                   r'部门|人事|办公室|经理|主管|打印店|同事|负责人|老师|大堂|平台|公司')
OPTION=re.compile('也可以|都可以|随便|差不多|也行|也不行|要不然|哪个|都要|还要|再要|各来|你看|再商量|任意|由你|还是说|也要|要问|没定|当备选|也来|也给|再给|都留')
ROUTE=re.compile(r'(?P<dir>从|往|向)?(?P<gate>[东西南北正前后侧][门口侧]|[左右][边侧])(?P<act>进去|进来|进|出来|出去|出|走|上车|下车|绕过去|过来|过去)')
WHEN=re.compile(r'(?P<time>(?:今[天晚]|明[天晚早]|后天|周[一二三四五六日天])?(?:上午|早上|中午|晚上|下午)?'
                r'[零一二三四五六七八九十两\d]{1,3}点(?:一刻|三刻|半|[一二三四五六七八九十零两\d]{1,3}分?)?)'
                r'(?:到|在|去)(?P<place>[一-鿿]{1,5}(?:门|口|侧|站|厅|店|广场|中心|楼|馆|室|楼下|楼上))(?P<goal>集合|见面|见|碰头|会合|出发|上车|下车)?')
FIRST=re.compile('^(?:不|不对|不是|不不|这不对|还是不对|我说错了|我记错了|说反了|错了|说错了|口误|改一下|换一下|我记岔了|我改一下|我口误了|我弄反了|我搞错了)$')
NEXT=r'(?:(?:那|我|最后|最终|咱们|我看|算了|不对|等一下)?(?:还是|就|改为|换成|改成|确定|最后|最终|确定要|确定是|用|选|要|决定|定)?(?:选|用|要|定|决定|就)?)'
MODIFIERS=(r'热|冷|凉|温|常温|冰|冰镇|温热',r'大号|中号|小号|大杯|中杯|小杯|特大号|加大号|超大号',
           r'原味|[一-鿿]{1,3}味',r'微辣|中辣|麻辣|清淡|香辣|特辣|超辣',r'深?红|浅?蓝|黄|黑|灰|白|绿|粉|紫|橙|棕',
           r'(?:浅|深|淡|亮|暗|天|玫|藏|米|酒|墨|银|宝|草|奶|明|湖|海|卡其|咖啡)?[红蓝黄黑白橙绿粉灰紫棕金银青]?色')
COUNTED=re.compile(r'(?:杯|瓶|壶|碗|盒|份|条|件|根|块|盘|袋|包|支|顶|罐|把|双|个|对|套|只|台|张|件|箱|个|枚)$')
UNLIKELY=re.compile('或|和|还|给|跟|再|也|买|用|说|订|先|要|行|点儿|方便|想|去|问|不|每|没|转|改|送|太|有|点了|为|但|还|打算|然后|我|他|你|她|阿|们|押金|价格|[的一二三四五六七八九十〇两]')
CONCRETE=re.compile('汁|咖啡|茶|酒|水|牛奶|拿铁|美式|奶昔|豆浆|可可|豆奶|巧克力|汤|酸奶|饮料|牛乳|冰淇淋|面|饼|粉|饭|鱼|肉|烤串|'
                    '披萨|汉堡|蛋糕|菜|冰激凌|糖|面包|饺子|衣|外套|围巾|毛巾|袜子|靴子|箱|杯|枕|雨伞|鞋|帽子|衬衫|手套|背包|气球|文件袋|盒|椅子|箱子|盒子|壶|背心|口罩|裙子|袋子')
WHY=re.compile('太.{0,4}(?:了|窄|小|大|重|挤|高|热|冷|远|近|硬|软|薄|厚|长|短)|放不下|放不了|不好带|比较[窄小大重挤]|容易.{1,5}|会坏|不方便|来不及|装不下|没地方|太晚')
REASON_END=re.compile(r'(?:只好|就得|那就得|还是得|还得|还是要|得|还是|那就|所以要|要)$')
TASK=re.compile(r'用|放|搬|带|摆|选|拿|装|坐|做|写|买|定|订|贴|穿|取|吃|加|走|换|切|煮|试|去|挂|呼叫|找|开|请|装上|借|看')
HISTORY=re.compile(r'^(?:(?:我|咱们|我们)?(?:本来|原先|原来|开始|刚才|刚刚|最初|当时)?(?:想说|说|打算|想))$')


def protected(text):
    speech=re.sub(r'^(?:我|我想|麻烦我)?(?:跟|和|对)你(?:说|讲)一?(?:声|下)?[啊哦嗨好]?[，,。；;]','',text)
    if REPORTED.search(speech) or HAZARD.search(text):
        return True
    # Never replace a named recipient in a dictated action. An explicit
    # correction between generic roles or channels is still preview-only.
    for m in SEND.finditer(text):
        body=CUT.split(text[m.end():].lstrip('我的'))[0].rstrip('吧啊了。就行就好')
        if re.fullmatch('[一-鿿]{1,4}(?:分店|门店|分公司|公司|仓库|部门|办公室|小区|站点)',body):
            continue
        if not body or not CONTACT.fullmatch(body):
            return True
        if m[0] in ('抄送','收件','联系','联络'):
            return True
    return False


def segments(link):
    return [s.lstrip(FILL) for s in CUT.split(link) if s.lstrip(FILL)]


def modifiers(text,at,prob,bound):
    """A temperature/size/colour can replace only its own attribute. Carry the noun exactly."""
    p,e,q,u,v=at
    if prob<.72 or bound<-.25 or not 0<=p<e<=q<u<v<=len(text):
        return
    prefix,old,link,last,tail=text[:p],text[p:q],text[q:u],text[u:v],text[v:]
    if (len(old)>12 or CUT.search(old+last) or not COUNTED.search(prefix)
            or OPTION.search(link+tail) or re.search(r'[?？]|也不|[，,。；;]不对',tail)):
        return
    seq=segments(link)
    if not 1<=len(seq)<=5 or not FIRST.fullmatch(seq[0]):
        return
    for grammar in MODIFIERS:
        attrs=r'(?:'+grammar+r')'
        orig=re.fullmatch('('+attrs+')(的?)([一-鿿]{1,7})',old)
        target=re.fullmatch('('+attrs+')的?',last)
        if not orig or not target:
            continue
        noun=orig[3]
        if (UNLIKELY.search(noun) or not CONCRETE.search(noun)
                or e!=q and text[e:q]!=noun or orig[1]==target[1] and len(seq)<3):
            continue
        advanced=False
        for part in seq[1:]:
            if re.fullmatch(NEXT,part) or FIRST.fullmatch(part) or part in ('算了','等一下','等等','等下'):
                continue
            if not re.fullmatch(NEXT+attrs+'的?吧?',part) or advanced:
                break
            advanced=True
        else:
            if re.match(r'^(?:的)?[一-鿿]',tail) and not re.match(r'^[哦啊吧呢呀啦了]*(?:[，。；;！!,]|$)',tail):
                continue
            if orig[1]==target[1] and not advanced:
                continue
            return prefix+target[1]+orig[2]+noun+tail


def parallel(text,at,prob,bound):
    """Retain a shared preposition or an entire last time-and-place pair. No slot mixing."""
    if prob<.96 or bound<-.24:
        return
    p,e,q,u,v=at
    if not 0<=p<e<=q<u<v<=len(text) or e!=q:
        return
    prefix,old,link,last,tail=text[:p],text[p:q],text[q:u],text[u:v],text[v:]
    seq=segments(link)
    if len(seq)<2 or len(seq)>5 or not FIRST.fullmatch(seq[0]) or OPTION.search(link+tail):
        return
    for pattern in (ROUTE,WHEN):
        a,b=pattern.fullmatch(old),pattern.fullmatch(last)
        if not a or not b:
            continue
        middle=[z for z in seq[1:] if not FIRST.fullmatch(z) and z not in ('等等','等下','等一下','算了','我看错了') and not re.fullmatch(NEXT,z)]
        if len(middle)!=1 or not (m:=pattern.fullmatch(middle[0])):
            return
        if pattern==ROUTE:
            if (a['act']==m['act']==b['act'] and a['dir']==m['dir'] and b['dir'] in (None,a['dir'])
                    and not re.search('还要|之前|之后|然后|的话|就能',link+tail)):
                return prefix+('' if b['dir'] else a['dir'] or '')+last+tail
        elif (len(seq)>=3 and (FIRST.fullmatch(seq[2]) or seq[2] in ('算了','等等','等一下','我看错了'))
              and not re.search('然后|之前|之后|如果|要是|暂时|先|可能|再去|再到',text)
              and not re.search('上午|下午|早上|明天|今天|晚上|上周|下周|星期|周',old+middle[0])
              and not set([m['goal'],a['goal']])-{None,b['goal']}):
            return prefix+last+tail


def reason(text,at,prob,bound):
    """Only separate a stated reason if the corrected action has the same predicate."""
    p,e,q,u,v=at
    if not (prob>.95 and bound>-.22 and 0<=p<e<=q<u<v<=len(text) and e==q):
        return
    prefix,old,link,last,tail=text[:p],text[p:e],text[q:u],text[u:v],text[v:]
    seq=segments(link)
    if (not 2<=len(seq)<=3 or not FIRST.fullmatch(seq[0]) or not 2<=len(old)<=8 or
            not 2<=len(last)<=8 or OPTION.search(link+tail) or CUT.search(old+last) or
            re.search('如果|没有|除非|然后|只能|但是|还有|必须|明天|以后|应该|刚好|至少|可能|虽然|不能|才会|否则|要是',link)
            or re.search(r'不|没|别|他|她|你|我|叫|给|转|再|[零一二三四五六七八九十两\d]',old+last)):
        return
    cue=REASON_END.search(seq[-1])
    if not cue:
        return
    why=seq[1][:cue.start()] if len(seq)==2 else seq[1] if not cue.start() else ''
    if not 3<=len(why)<=12 or not WHY.search(why):
        return
    if not (old[0]==last[0] and TASK.fullmatch(old[0]) or old[-1]==last[-1] and TASK.fullmatch(old[-1])):
        return
    modal=cue[0]
    if not prefix or HISTORY.fullmatch(prefix):
        return why+'，'+modal+last+tail
    if prefix.endswith(('要','想','得','需要','最好')):
        prefix=re.sub('需要$|最好$|要$|想$|得$','',prefix)
        if 1<=len(prefix)<=8 and not re.search(r'我|他|她|你|[，。；]|不|没|别|如果|再|已经|去|给|当时|已经|可能|应该',prefix):
            return why+'，'+prefix+modal+last+tail


def maintain(text,out):
    if not out or out==text:
        return False
    for m in re.finditer(r'(?:我|你|他|她|大家|咱们|我们)([东南西北正前后侧][门口侧]|[左右][边侧])(?:进|出|上车|下车)',out):
        if m[0] not in text:
            return False
    if any(z[0] not in text for z in re.finditer('还是[冷热凉冰温]的吧|[的]{2}|从从|往往[东西南北]|要得|得要|得必须|在到|到在',out)):
        return False
    for word in CONCRETE.findall(text):
        if word not in out and re.search('(?:[冷热冰温凉]|[中小大][杯号]|[一-鿿]色)的(?:[吧啊]|[，,。；;]|$)',out):
            return False
    return True

