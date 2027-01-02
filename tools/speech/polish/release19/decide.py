"""Conservative, explicitly requested oral editing for the local application.

A repair needs a complete surviving operand. Only characters from the source
may remain. Compound corrections replace a single slot, never a list. No
timestamps, received characters or scores are kept between calls.
"""
import re
import boundaries19 as guard


class RevisionFilter:
    exact = re.compile(
        r'原[句文话样声稿]|口令|照[抄录念]|逐字|一字不|转述|字面|这(?:几|两|[一二三四五六七八九十])个字(?:[，。！？?]|本身|而已|吗|$)|[词字]本身|'
        r'(?:错|口误|改口|重复|前面|过程|中间|停顿|说过|说的).{0,8}(?:不删|留着|保留|'
        r'照写|记下|写上|留下|别动|都记|也要)|(?:留着|保留|别删|不要删|全记|照录).{0,8}'
        r'(?:口误|更正|改口|原|前|过程|重复|错)|不要(?:帮我|再)?(?:改|纠正|修改|整理)|'
        r'不要动|不许改|不要润色|[“”「」《》‘’\x22\x27]|代号|字符|举个例|比如说|举例|示例|'
        r'请保留|内容不变|照着念|别修|别润色|故意念|对话|演员|歌词|台词|引语|绕口令|故意|强调|一遍一遍|原封不动|谐音|拼写')
    stop = re.compile(
        r'[a-zA-Z@#=_+*/\\:%～~<>￥$…（）()\n、]|[\d零〇一二三四五六七八九十百千万两]+'
        r'(?:元|块钱|角钱|毫升|克|片药|万|美金|美元|公斤|万元|码)|[0-9]{4}|'
        r'安全带|危险|防护|防火|急救|高空|警报|安全帽|警告|救命|紧急|卡号|账号|密码|验证码|转账|转款|账户|余额|税|押金|现金|金额|价格|付[款钱]|打款|'
        r'充值|红包|收费|收钱|支付|合同|签字|公章|医生|药|病|病历|处方|手术|贷款|借款|'
        r'地址|姓名|电话号|密码|指令|命令|删除|报警|权限|授权|泄露|发票|证件|订单|车牌|'
        r'分别|各自|每人|分[批摊组]|其他人|另外|先后|第一[个次]|第二[个次]|同时|两边|'
        r'如果|只要|除非|假[如设]|要是|否则|不然|的话|既然|因为|所以|虽然|但是|然而|不过|'
        r'然后再|完成后|之前|以前|之后|以后|之后再|本来就|今天.{0,8}明天|昨天.{0,8}今天|'
        r'不要|不能|不许|不行|不去|不想|不用|不准|并非|不是说|其实不|也不是|而是|'
        r'谁说|听说|[他她你您]们?(?:说|讲|问|提议|表示)|说了|我说的|有人|发言|'
        r'到底|还没定|暂时|未定|看情况|考虑一下|商量|另一个|建议|或是|或者|要么|'
        r'一起|都[用好要行去可以有参加]|两种|两件|另算|一共|总[数共计量]|各[有买一两]|'
        r'其[一二]|一方面|有[的些]人|原[先来本]|备选|备份|备用|不仅|不管|仍[然旧]|'
        r'选项|前者|后者|一种是|比起|一个是|一个叫|第一种|第二种')
    separate = re.compile(
        r'不同|不是同一|两个[人词牌项名字地点品牌]|两个人|两个地方|一[左前]一[右后]|'
        r'有区别|各有|名字|另[外有]|品牌|艺名|网名|署名|绰号|错别字|叫做|新[写款]|旧[款名]|'
        r'地图上也|也在地图|作品名|创意|海报上|广告语|印着|就写|写作|就叫|地名|外号')
    meta = ('keepRecord','keepTerm','keepIdentity','keepLiteral','keepSpeaker',
            'disputedIntent','reportedSpeech','verbatim','keepArguments')
    switch = re.compile(
        r'^(?:[哦噢啊呃嗯唉哎诶]{0,3})(?:不|不对|不是|错了|说错了?|等一下|等会儿?|等等|'
        r'等下|算了|算了吧|我(?:弄|说|记|看|报|搞|听|想)错了?|我记反了)$')
    final = re.compile(
        r'^(?:[嗯呃哎啊哦唉噢]{0,3})(?:(?:最[后终]|确定|确认|确定下来|定了|说好了|就定|改为|'
        r'改成|换成|决定|实际|改到)(?:还是|就|定在|定为|选|是|在|要)?|还是|就(?:按|要|选|用|定|改)?)')
    pause = re.compile(r'[，,。.!！;；?？]')
    filler = re.compile(r'[唉哎呃嗯诶哦啊噢]{1,3}')
    unit = re.compile(
        r'(?P<number>[0-9零〇一二两三四五六七八九十百]{1,4})'
        r'(?P<unit>点(?:半|一刻|三刻|[一二三四五六七八九十零\d]{1,3}分)?|号|小时|分钟|天|晚|份|'
        r'人|位|桌|个|只|双|支|瓶|箱|件|袋|本|套|张|杯|圈|包|组|把|盒|盏|层|盘|台|段|节|场|页|朵|趟)')
    week = re.compile(r'(?P<number>(?:星期|礼拜|周)[一二三四五六日天1-7])(?P<unit>[上下]午|晚上|早上|中午)?')
    label = re.compile(r'(?:[你我他她]们?|咱们|爸爸|妈妈|同事|同学|大家|老师|孩子)(?:也|都|又)?$')
    actors = re.compile(r'咱们|[你我他她]们?|爸爸|妈妈|父亲|母亲|哥哥|姐姐|妹妹|弟弟|爷爷|奶奶|阿姨|叔叔|丈夫|妻子|孩子|同学|主任|师傅|同事|老师|领导|经理|主管|老板|助理|[小老][\u4e00-\u9fff]')

    @classmethod
    def literal(cls, text):
        return bool(cls.exact.search(text))

    @classmethod
    def protect(cls, text, context, result):
        """Extent of a proper name or a contrast must survive a text-only turn."""
        out, stats = result
        if (not isinstance(text,str) or out==text or len(text)>4000
                or any(v for k,v in stats.items() if 'fallback' in k.lower())):
            return result
        combine=(context[-180:]+'。'+text) if context else text
        if cls.literal(combine) or (len(out)==len(text) and cls.separate.search(combine)):
            return text, dict(keepLiteral=1)
        return result

    @classmethod
    def clauses(cls, s):
        last=0
        for hit in cls.pause.finditer(s):
            if hit.start()>last:
                yield (s[last:hit.start()],last,hit.start())
            last=hit.end()
        if last<len(s):
            yield (s[last:],last,len(s))

    @classmethod
    def slot(cls, s):
        """One typed amount, or one weekday, including a stable day part."""
        candidates=[(m,'weekday') for m in cls.week.finditer(s)]
        candidates.extend((m, 'time' if m['unit'].startswith('点') else m['unit'])
                          for m in cls.unit.finditer(s))
        if len(candidates)!=1:
            return
        m,kind=candidates[0]
        if m.start() and s[m.start()-1] in '几第每周约多上下几两三四五六七八九十':
            return
        return (kind,m[0],s[:m.start()],s[m.end():])

    @classmethod
    def decide_last(cls, text, parts):
        # A correction followed by a second, definite replacement. A
        # hesitation by itself does not authorize removing another number.
        if re.search('慢着|改天|别急|先别|没决定|再说|等电话|等人|听我念|示范|收回|待定|想想|以后再|算错|都别|示意|不行|别定|可以吗|听完|还在想|没确认|未定',text):
            return
        if len(parts)<4 or any(q in text for q in '?？') or re.search('各要|其余|轮流|分两|轮班|分别|都定|[先再]给|一人一|上限|下限|[第每]一[天组次]',text):
            return
        anchor=cls.slot(parts[0][0])
        if not anchor or not cls.switch.fullmatch(parts[1][0]):
            return
        kind,first,prefix,ending=anchor
        if len(prefix)>15 or len(ending)>5 or re.search('没|别|不|未|禁止|原定|预计|预估|可能',prefix):
            return
        mid=cls.slot(parts[2][0])
        if not mid or mid[0]!=kind or mid[2] or mid[3] not in ('','吧',ending):
            return
        j=3
        if cls.filler.fullmatch(parts[j][0]) and len(parts)>4:
            j+=1
        # A first-person interjection is not an instruction to wait until
        # somebody checks. Leave pending or delegated decisions intact.
        if re.fullmatch('我(?:刚才|刚|又|再)?(?:查|看|核实|确认|数)(?:过|了一下)了?',parts[j][0]):
            if j+1>=len(parts):
                return
            j+=1
        cand=parts[j][0]
        step=cls.final.match(cand) or re.match('^是',cand)
        if not step:
            return
        last=cls.slot(cand[step.end():])
        if not last or last[0]!=kind or last[2] or len({first,mid[1],last[1]})!=3:
            return
        # A fourth number, a change in day part, a different predicate or
        # another clause with a repair cue leaves open multiple readings.
        tail=text[parts[j][2]:]
        if (re.search(r'(?:另|又|再|还是|不是|等等|改成|不对|换成|[0-9]|[一二三四五六七八九十百两]个)',tail)
                or cls.week.search(tail) or cls.unit.search(tail)
                or (ending and last[3].rstrip('吧呀啊') not in ('',ending.rstrip('吧呀啊')))):
            return
        if kind=='weekday':
            times={m[0] for v in (first,mid[1],last[1]) if (m:=re.search('上午|下午|晚上|早上|中午',v))}
            if times and any(not any(t in v for t in times) for v in (first,last[1])):
                return
            if len(times)>1:
                return
        if ending and not re.fullmatch('(?:送|赶|取|收|返)?到|出发|发车|见面?|集合|到达|开始|开会|到场|结束|走|交|前|后|吧',ending):
            return
        if last[3] and last[3]!=ending and not re.fullmatch('到|见面?|交|开始|走|吧|啊|呀',last[3]):
            return
        if not prefix and not ending and not last[3]:
            return
        return prefix+last[1]+(last[3] or ending)+tail,1

    # The two repeated segments are separated by a pause. Retain the reason,
    # not merely the final command. Requiring a shared predicate or explicit
    # replacement avoids collapsing actions performed by different people.
    action = re.compile(r'^(?P<topic>(?:咱们|我们|你们|你|我)?(?:今[天晚]|明[早晚]|明天|今晚|下午|上午|周[一二三四五六日])?)'
                        r'(?P<adverb>就|先|想|准备|打算)?(?P<verb>提醒|通知|叫|让|坐|买|订|点|穿|'
                        r'选|拿|用|换|开|骑|去|带|吃|喝|看|试试|走|跑步|等|给|请|找|借|发|问|戴|租|约)'
                        r'(?P<item>[一-鿿]{0,7}?)(?:吧|啊|呀)?$')
    report = re.compile(r'没|缺|并不|[不无]|够|太|来不了|只有|少|坏|忙|'
                        r'(?:热|冷|长|短|大|小|多|暗|远|晚|挤|贵|难|差|下雨|下雪|停|睡|走|关门|打烊)了|'
                        r'得[去上下回]|(?:着急|上课|上班|出差|请假|有事|堵车|下班|下班了|生病)|挺.{1,3}的')
    reject_reason = re.compile(r'要不要|第[一二三四五]|先|就要|改到|不对|等等|算了|换[成到]|最后|改成|'
                               r'选|确认是|后面|前面|之后|前提|只有.*才|已经.*(?:买|发|拿|走)|[我你他她]们?也')
    choose = re.compile(r'^(?:(?:咱们|我们|你们|我|你))?(?:还是|那就|就|先|改成|改为|改用|改坐|换成|换)')

    @classmethod
    def same_request(cls, first, last, why):
        operand=re.compile(r'(哥哥|姐姐|弟弟|妹妹|爸爸|妈妈|我|他|她|同事|师兄|师姐)(来|去|过来|过去|进去|试试|出场|帮忙|参加|陪你)')
        x,y=operand.fullmatch(first),operand.fullmatch(last)
        return bool(x and y and x[1]!=y[1] and x[2]==y[2] and why.startswith(x[1])
                    and why.count(x[1])==1 and y[1] not in why
                    and not cls.actors.search(why[len(x[1]):])
                    and re.match('忙|得|在|去|还在|有事|没空|来不了|出差|上班|上课|回家|迟到|休息|睡着',why[len(x[1]):]))

    @classmethod
    def pivot(cls, text, parts):
        if len(parts)<4 or any(q in text for q in '?？'):
            return
        old,cue,why,new=[part[0] for part in parts[:4]]
        if (not cls.switch.fullmatch(cue) or not (m:=cls.action.fullmatch(old))
                or not 3<=len(why)<=16 or not 2<=len(new)<=15 or cls.reject_reason.search(why)
                or not cls.report.search(why) or re.search('再说|没定|也行|也要|另[有买]|先别|别急|别[发用]|未必',text)):
            return
        tail=text[parts[3][2]:]
        # Additional clauses may revoke the apparent decision. The
        # baseline retains its own tests for longer connected requests.
        if tail.strip('，,。.!！') or re.search('慢着|别急|先别|再说|等电话|听我念|示范|收回|待定|想想|以后再|没决定',text):
            return
        if (re.search('还是|等等|算了|不行|不对|再|他[们也]|反悔|算上|都要|另[外有]|替换|改成|一起|分开|原先',tail)
                or sum(bool(cls.switch.fullmatch(p[0])) for p in parts)!=1):
            return
        if not m['item'] and m['verb'] not in ('跑步','走'):
            return
        verb=m['verb']
        explicit=cls.choose.match(new)
        continuation=cls.action.fullmatch(new)
        same=continuation and continuation['verb']==verb
        # A cause can intervene between a cancelled journey
        # and a new means of travel. Keep its whole phrase intact.
        if (verb=='去' and m['item'].startswith(('坐','搭','乘','开','骑'))
                and len(m['item'])>=3 and why.startswith(m['item'][1:])
                and re.fullmatch(r'(?:我们|咱们)?(?:改|改为|换|换成|那就|就|还是)?(?:坐|搭|乘|开|骑|走)[一-鿿]{1,6}',new)):
            same=True
        if not explicit and not same:
            return
        if (not same and not re.search('还是|那就|改|换|就在',new)
                or re.search('(?:得|要|只|让|请|被|别|没|不|从|等|已经|上次|上回|取消|停|还给)',m['item'])):
            return
        # Pronouns and time anchors remain on the surviving action. If the
        # other clause has a different subject or day, do not assign it one.
        topic=m['topic']
        person=cls.actors.match(topic)
        new_person=cls.actors.match(new)
        if person and ((new_person and person[0]!=new_person[0])
                       or (not new_person and cls.actors.search(new))):
            return
        if new_person and not person and not (m['verb']=='去' and new_person[0] in ('我们','咱们')):
            return
        if topic and not new.startswith(topic):
            if (cls.actors.match(new) or re.match('(?:今|明|下|周|上[午周])',new)
                    or re.search('我[的们]|你[的们]|他[的们]|她[的们]',why)):
                return
            new=topic+new
        if re.search(r'^(?:[^，]{0,5}?)?(?:我们|我|你们|你|咱们)?(?:就|先|应|可以)?(?:还是)?(?:吧|呢|啊|好|这么办)$',new):
            # "Let X come; X is busy; let Y come" is a complete request.
            # Both requests must have the same predicate, and the reason
            # must be specifically about X, not a third person.
            if (not same or verb!='让' or topic or not continuation or continuation['topic']
                    or not cls.same_request(m['item'],continuation['item'],why)):
                return
        if (not same and not re.search('穿|坐|步行|走|待|用|改|选|做|找|换|拿|买|租|点|带|开|骑|去|在家|叫|请|坐车',new)):
            return
        if (m['item'] and re.search(r'[0-9零一二两三四五六七八九十]|的时候|过[了的]|对吧|成功|本来|还要',m['item'])):
            return
        if m['verb']=='让' and (not m['item'] or not new.endswith(m['item'][-1]+'吧') and not new.endswith(m['item'][-1])):
            return
        return why+text[parts[2][2]:parts[3][1]]+new+tail,2

    # Permit a truncation of a compound only with evidence on *both* sides.
    # E.g. an object marker followed by a half noun and a longer object.
    prefix = re.compile(r'把|给|将|有|是|让|问|买|拿|备|用|做|想|一个|这个|那个|这本|那本|'
                        r'那个|这张|那张|一[张套件支袋本份台]新?的?|我们的|大家的|[上下]周的|想要|刚才的|'
                        r'听一遍|看一遍|找一下|想请|下周要|去买|说的|需要|准备|里的|看到|这个是|是个|'
                        r'订了|买了|拿了|借了|帮我|请|仍然|先|只要|这次是')
    compound = re.compile(r'[一-鿿]{1,7}(?:书|员|室|处|厅|馆|楼|班|所|表|单|盒|本|站|'
                          r'稿|仪|卡|册|机|包|线|厅|器|箱|机|图|音|料|练|片|店|纸|门|'
                          r'节|表|会|流程|项目|设备|系统|学校|中心|活动|内容|家长|场地|时间|方案|'
                          r'式|办公室|记录|意见|意见表|报告|安排|作业|文件|计划|手册|公司|大厦)')
    noun_tail = re.compile(r'^(?:器|机|仪|线|盒|稿|案|片|纸|音|练|料|馆|店|手册|表|单|本|书|室|员|证|卡|'
                              r'站|厅|楼|校|队|包|节|册|设施|单位|项目|时间|任务|系统|文件|报告|设备|中心|公司|'
                              r'装置|记录|计划|协会|区域|实验|场地|会议|办公室|活动|资料|人员|图|大厦|式|方式)')
    predicate = re.compile(r'^(?:系(?!统)|挂|掉|去|写|说|看|送|借|已经|走|给|能|做|会(?!议)|拿|放|用|吃|带|打|放在|还有|'
                           r'在|要|从|到|等|让|找|没|真|是|买|确实|装好|分给|换|开[着了]|再|才|自己|不错|都|有|挺|得)')
    hold_repeat = re.compile(
        r'真的|特别|特别是|非常|重要|一定|必须|强调|绝对|谢谢|永远|千万|太好|知道|明白|对对|'
        r'还有|可以|加油|好好|个个|试试|看看|说说|等等|快快|偏偏|轻轻|分别|'
        r'^(?:自己|[爸妈爷奶哥哥姐姐叔阿姨孩子老师同学学生]|没有|不是|才|再|和|或|嗯|啊|吧|呀|吗|'
        r'了|的|在|什么|多少|各|每|不|要|能|可|真|好|去|太|钱|还有|那|这|再|很|大|小|对|别|喂|'
        r'[零两一二三四五六七八九十百千万0-9])$')
    suffix_start = re.compile(r'^[我你他她它]们?|咱们|有人|大家|就|先|又|再|都|然后|很|跟|是|已经|'
                              r'得|要|也|才|更|不|可|才|好|有空|一起|上[周次]|今天|明天|昨天|但|'
                              r'算了|就是说|还是|另|还有|做完|说|不要|给|换|改成|[，,。；;！!?？]')
    risky_repetition = re.compile(r'(?:(?:[零两一二三四五六七八九十百千万0-9]+)(?:次|天|件|个|人|份|回|场|周|月|斤|年|套|张|袋|包|日|位|台|册|盒|口|点|小时|号|页|队|批))')

    @classmethod
    def repeat(cls, text, parts):
        if any(mark in text for mark in ('不是','并非','只是','是吧','对不对','原来','再来一','的话','各自','各个','不不','；',';')):
            return
        if any(cls.switch.fullmatch(s) for s,_,_ in parts):
            return
        pronouns=list(re.finditer(r'(我们|你们|咱们|他们|她们)\1(?=[这那]儿|这[里边个家]|那[里边个家]|'
                                  r'(?:今天|明天|能不能|打算|准备|要不要|是不是|先|刚才|大概|已经))',text))
        if len(pronouns)==1 and not re.search('都说|各位|两个|分别|总说|一直说|是你们|是我们',text):
            k=pronouns[0]
            # Never merge the object of one predicate with the subject
            # of the next, even if the ASR omitted the comma.
            if (not k.start() or re.search(r'(?:[，,。！？!?]|问一下|请问一下|顺便问一下|那么|然后|其实|但是|看来|所以|可能|估计|我觉得|是不是)$',text[:k.start()])):
                return text[:k.start()]+text[k.start()+len(k[1]):],3
        options=[]
        for i,(left,a,b) in enumerate(parts[:-1]):
            j=i+1
            filler=cls.filler.fullmatch(parts[j][0])
            if filler:
                j+=1
            if j==len(parts):
                continue
            right,c,d=parts[j]
            if re.search('别删|不要删|只是重复|还给|安全|不同|两种|照着|别动|二者|分开',text):
                return
            if not re.fullmatch('[，,](?:[哦啊嗯呃哎唉诶]{1,3}[，,])?',text[b:c]):
                continue
            limit=min(6,len(left),len(right)-2)
            for n in range(limit,0,-1):
                piece=left[-n:]
                if not right.startswith(piece):
                    continue
                prefix=left[:-n]
                suffix=right[n:]
                if (cls.hold_repeat.search(piece) or piece[-1] in '了过着呢上下里外然呀嘛哦'
                        or re.search('^(?:再|很|也|在|昨天|今天|明天|就|还是|要不要|另外|先|都|不过|之后)',suffix)
                        or re.search('^(?:是|也|还|那|都|每|又|各)|不会|不行|的话',piece)
                        or re.search('(?:老|小|大|姓|名叫|说|一共|听见|听到|喊|写|唱|看到|跟|问)$',prefix)
                        or text.count(piece)>2 or suffix.startswith(piece) or left==right):
                    break
                anchor=any(m.end()==len(prefix) for m in cls.prefix.finditer(prefix))
                compound=cls.compound.match(right)
                extends=compound and compound.end()>n and not cls.suffix_start.search(suffix)
                if re.search(r"[一二三四五六七八九十百千万0-9两]",piece) and not cls.risky_repetition.fullmatch(piece):
                    break
                if cls.risky_repetition.fullmatch(piece):
                    if not (anchor and re.fullmatch('一[套张份本件台袋]',piece)
                            and re.match('[新旧大小长短]的.{1,}',suffix)):
                        break
                elif cls.risky_repetition.search(piece):
                    break
                if (len(piece)==1 and not (anchor and extends)
                        or not re.fullmatch('[一-鿿]+',piece) or not prefix):
                    break
                if cls.predicate.search(suffix):
                    break
                strong=bool(anchor and extends and (filler or cls.noun_tail.match(suffix)
                                                    or piece in ('一套','一张','一份','一本','一件','一台','一袋')))
                # A day-of-week word after a repeated day-part stem narrows
                # the time. Repetitions of two different times survive.
                calendar=(piece in ('上周','下周','这周','上个星期','下个星期','这个星期')
                          and re.match('[一二三四五六日天]',suffix)
                          and re.fullmatch('我|我们|他|他们|她|她们|你|你们|咱们|记得|说好',prefix))
                imperative=(piece in ('先别','别急着','暂时别','先不要') and filler
                            and re.fullmatch('你|大家|你们|请|请你',prefix))
                continuation=(len(piece)>=2 and filler and not cls.suffix_start.search(suffix)
                              and (re.search('(?:本来是想|打算|准备|就是想|本想|可以|先|要)$',prefix)
                                   or anchor and cls.noun_tail.match(suffix)))
                if strong or calendar or imperative or continuation:
                    options.append((text[:b-n]+text[c:],4))
                break
        if len(options)==1:
            return options[0]

    @classmethod
    def amount(cls,text,parts):
        if len(parts)<3 or not cls.filler.fullmatch(parts[1][0]):
            return
        a,b=cls.slot(parts[0][0]),cls.slot(parts[2][0])
        if not (a and b and a[0]==b[0] and a[1]!=b[1] and not a[3] and not b[2]):
            return
        if (a[0] in ('weekday','time','分钟','天','晚','人','位','小时','号')
                or not re.search('买了|拿了|订了|用了|借了|要了|带了|准备了|点了|选了',a[2])
                or not re.fullmatch('[一-鿿]{2,6}',b[3]) or cls.suffix_start.search(b[3])
                or re.search('分别|一份|不同|那种|再要|又要|或者|也行|另一|都要|都行|两种',text)):
            return
        # Bare hesitation is not sufficient evidence to remove a subtotal.
        # Keep it whenever a following clause could explain either count.
        if (len(parts)>3 and (len(parts)!=4 or not re.fullmatch('还有[一-鿿]{2,6}',parts[3][0])
                or re.search('各|两|另一|总|数量|[一二三四五六七八九十]',parts[3][0]))):
            return
        return a[2]+text[parts[2][1]:],5

    @classmethod
    def inherited(cls,text,result,context,terms,audit):
        """Re-check a deletion produced upstream against *the complete turn*.

        In particular, a later cancellation outside the utterance parsed
        by an older tagger is still binding. A declined local proposal may
        not expose an earlier, partially resolved alternative.
        """
        if result[0]==text or any(v for k,v in result[1].items() if v and 'fallback'in k.lower()):
            return result
        # A verified, unambiguous earlier restoration can still be the
        # base of an independent, explicitly named field correction. All
        # other audio locks apply, and undo returns to the verified base.
        if (result[1].get('linkedSentence') and result[1].get('namedField')
                and result[1].get('roleCheck') and audit and audit.get('accepted')):
            audit=dict(audit,accepted=0)
        if (guard.reserved(audit) or guard.conditional(text,result[0])
                or context and (guard.hold(context[-192:]) or cls.literal(context[-192:]))
                or terms and any(isinstance(t,str) and t and text.count(t)!=result[0].count(t) for t in terms)):
            return guard.refuse(result,text)
        # Protect the original actor if a later qualification can attach
        # to either of two identical predicates. Apply this to inherited
        # proposals as well as to a newly recognized switch of subject.
        parts=list(cls.clauses(text))
        if len(parts)>=4:
            for pos in range(len(parts)-3):
                first,cue,last=[q[0] for q in parts[pos:pos+3]]
                if not cls.switch.fullmatch(cue):
                    continue
                tail=text[parts[pos+2][2]:]
                if not guard.hold(tail):
                    continue
                common=0
                for left,right in zip(first[::-1],last[::-1]):
                    if left!=right:break
                    common+=1
                if 2<=common<min(len(first),len(last)):
                    a,b=first[:-common],last[:-common]
                    if (a!=b and max(len(a),len(b))<=6
                            and (cls.actors.search(a) or cls.actors.search(b))
                            and first not in result[0]):
                        return guard.refuse(result,text)
        if len(text)>120:
            return result
        if len(parts)<3 or not cls.switch.fullmatch(parts[1][0]):
            return result
        clauses=[p[0] for p in parts]
        a,b=cls.slot(clauses[0]),cls.slot(clauses[2])
        # A bare competing amount followed by another amount can be
        # parsed as only one repair by the first-pass model.
        if a and b and a[0]==b[0] and not b[2] and b[3] in ('','吧',a[3]):
            later=[e for v in clauses[3:] if (e:=cls.slot(v)) and e[0]==a[0] and cls.final.match(v)]
            if later and (guard.hold(text) or any(v in result[0] and b[1] in result[0]
                                                  for v in clauses[3:] if cls.final.match(v)
                                                  and (t:=cls.slot(v)) and t[0]==a[0] and b[1]!=t[1])):
                return guard.refuse(result,text)
        action=cls.action.fullmatch(clauses[0])
        if action and len(parts)>=4 and cls.report.search(clauses[2]):
            subject=cls.actors.match(action['topic'])
            other=cls.actors.match(re.sub(r'^(?:那就|还是|那|换|改|另|请|让|就|先)+','',clauses[3]))
            if ((subject and other and subject[0]!=other[0])
                    or (action['verb']+clauses[2] in result[0] and action['verb']+clauses[2] not in text)):
                return guard.refuse(result,text)
            if guard.hold(text[parts[3][1]:]):
                return guard.refuse(result,text)
        if guard.hold(text) and len(parts)>=4 and not action:
            tail=text[parts[3][1]:]
            if guard.hold(tail) and any(clauses[0].startswith(clauses[2][:n])
                                         and clauses[0][-n:] in clauses[2] for n in (2,3)):
                return guard.refuse(result,text)
        return result

    @classmethod
    def preview(cls, editor, text, result, *, context='', terms=(), audit=None, predict=None):
        if (not isinstance(text,str) or not 4<=len(text)<=480
                or any(v for k,v in result[1].items() if 'fallback' in k.lower())):
            return result
        result=cls.inherited(text,result,context,terms,audit)
        previous=context[-192:] if context else ''
        if cls.literal(previous+text):
            return text,dict(verbatim=1)
        if (len(text)>94 or not text.strip() or cls.stop.search(text)
                or cls.separate.search(text) or re.search(r'[\s“”「」『』]',text)
                or previous or terms or guard.reserved(audit) or guard.hold(text) or (audit and any(audit.get(k) for k in
                ('manual','important','accepted','presence','overlap','hiddenSpeech','incompleteCheck','pairedReview')))):
            return result
        if result[1].get('verbatim') or result[1].get('reportedSpeech'):
            return result
        parts=list(cls.clauses(text))
        if not parts or len(parts)>10:
            return result
        candidates=[]
        for fn in (cls.decide_last,cls.pivot,cls.repeat,cls.amount):
            pair=fn(text,parts)
            if pair:
                candidates.append(pair)
        if len(candidates)!=1:
            return result
        dst,kind=candidates[0]
        if (dst==text or dst==result[0] or len(dst)<4 or len(dst)<len(text)*.29 or len(dst)>=len(text)
                or re.search('^[，,。!?！？]|[，,。]{2}|(?:的的|不不|是是|再再|就就|要要|还还|个个)',dst)
                or any(dst.count(c)>text.count(c) for c in set(dst))
                or any(text.count(k)!=dst.count(k) for k in ('吗','？','?','未','没','无','禁止','不许','不想','不让'))):
            return result
        if kind not in (1,2) and result[0]!=text:
            return result
        if kind in (1,2,5):
            if predict is None:
                if not hasattr(editor,'heads') or not all(k in editor.heads.text for k in ('dialog','turn')):
                    return result
                from argument19 import Evidence
                ok=Evidence(editor,text).paired((4,) if kind==5 else (1,2),.68,.42)
            else:
                ok=predict(text,(4,) if kind==5 else (1,2))
            if not ok:
                return result
        if kind==4 and text.count('别')!=dst.count('别') and '先别' not in dst:
            return result
        remaining=iter(text)
        projected=all(c in remaining for c in dst)
        if not projected and kind!=2:
            return result
        return dst,dict(explicitRevision=1,spontaneous=1,sourceProjection=int(projected),
                        retainedSubject=int(not projected),structuredRepair=kind)

