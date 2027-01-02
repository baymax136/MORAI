"""Sentence- and document-level constraints used by MORAI-Polish 0.3."""
import re

from codec import BLANK, DELETE

# Hard boundaries are preserved verbatim. A URL on one line must not disable
# cleanup of other paragraphs. Code blocks are handled as complete regions.
STRUCTURED = re.compile(
    r"^\s*(?:[-+*#>•·]|[0-9一二三四五六七八九十]+[、.)）])|\t|"
    r"[\[\]{}<>\\|@=#$\x60]|https?://|(?:[a-z]:\\)|(?:\d+[:：]\d+)|"
    r"(?:\d[，,]\d{3}(?!\d))|(?:\d[/至~～\-]\d)|(?:[\dA-Za-z][+*](?=\d))", re.I)
QUOTE = re.compile("[“”‘’「」『』《》【】\"']")
ALERT = re.compile(r"强调|重复|反复|喊|重要|警告|提醒|千万|着急|当心|小心|慢点|注意|多说|原话|念两|再说一遍")
KEEP = re.compile(r"建议|他说|她说|谁说|你说|意思|如果|是否|确认|假如|要是|不应|假设|禁止|不能|暂不|不许|别把|不要|没让|不用|无需")
SAFETY = re.compile(r"账号|帐号|口令|令牌|密码|密钥|验证码|手机号|付款|余额|实付|收款|发票|单价|总价|价格|金额|转账|支付|扣款|汇款|编号|端口|订单|版本|地址码|数量限制|百分之")
NUMERIC = re.compile(r"[0-9零〇幺两一二三四五六七八九十百千万亿%％]")
REPAIR = re.compile(r"(?:不对不对|不对|[啊哦噢]不|我?说错了|口误|改一下|等一下还是|等等还是|我是说|应该是)")
TRANSITIVE = r"(?:改为|改成|调整为|调整到|改到|改在|挪到|调到|调成|安排在|移到|设成|设为|换成|换为|订|订在|安排|定在|约在|选用|采用|选择|选|用|放到|放在|送到|运到|寄给|寄到|寄往|交给|拿|填|写|带|买|吃|喝|找|联系|叫|要|留|寄|是|去)"
HEAD = re.compile("(?:"+TRANSITIVE+"|定|改用|选定|预订|预定|寄出|交到|换到|推到)$")
UNIT = re.compile(r"(\d{1,3}|[零一二三四五六七八九十两]{1,3})(包|箱|台|袋|个|盒|支|瓶|杯|张|把|本|组|枚|条|件|份)")
ENDING = re.compile(r"(?:不对(?:焦|称|齐|劲|等|应|外|接|的话)|说错了(?:话|吗|就|什么|没有)|(?<!不)对不对)")
DOMAIN = {
    "重试": ("请求失败","失败后","超时后","出错后","断线","重连","传输失败"),
    "服务器": ("机房","机柜","磁盘","节点","关机","宕机","进程","硬盘","端口","负载","断电"),
    "日志": ("崩溃","故障","审计","报错","后台","服务端"),
    "权限": ("访问","只读","写入","授权","拒绝","用户组","管理员"),
    "连接": ("蓝牙","耳机","无线","设备断开","网络","长连接"),
    "接口": ("返回值","调用","通信","超时","前端","后端","开发"),
}
TOPIC = re.compile(r"^(?:另外|再说说|其次|还有|与此同时|接下来|除此之外|除此以外|最后|换个话题|关于|下一[项个步]|至于|总之|总的来说|以上|顺便|另一方面|第[一二三四五六七八九十]点|刚才那)")
CONTINUE = re.compile(r"^(?:也|但是|但我|所以|因此|并且|然后|如果|因为|这时|这样|再把|同时|还是|而且|对了|比如|否则|那就|才|才能|才会|而是|去|的|了|以及|和|再去)")
PRESERVE_SIG = re.compile(r"[A-Za-z0-9_]+(?:[.+-][A-Za-z0-9_]+)*(?:%|％)?|[A-Z]\+\+|[+%-]\d+")
MODAL = re.compile(r"不会|不许|不准|禁止|不要|不是|不允许|必须|尚未|无需|不用|不必|没有|还没|务必|不能|不可以|取消|拒绝|请勿|一定要|先别|别再|暂时不|不能够")
ACTIONS = re.compile(r"删除|支付|转账|关闭|打开|重置|安装|提交|发布|取消|撤销|清空|覆盖|上传|发送|执行|推送|启用|禁用|卸载|替换")
ECHO = re.compile(r"(?:不对(?:我是说)?|我?说错了|口误|[哦噢啊]不|等一下还是|等等还是|应该是)")
ECHO_VERB = re.compile(r"(?:(?:再|先|想|要|准备)?(?:"+TRANSITIVE+r"|到|乘|坐|订购|预订|定|选定|下车到|约|发给|调整成|写在|摆在|搬到|换到|放进|转到|通知|告诉|交到))$")
COUNTED = re.compile(r"([一二三四五六七八九十两]{1,3}|[1-9]\d?)([台包箱袋个盒支瓶杯张把本组枚条件份盘碗套双根只盆罐块片斤间幅])")
QUALIFIED = re.compile(r"金额|单号|房号|单据|交易|号码|税额|费用|价格|收件人|付款|账号|账户|银行|存款|版本|地址码|卡号|凭证|汇款|收款|欠款|退款|定金|预算|编号|权限|授权|成本|用户名|密码|验证码|口令|联系方式")
REPORT = re.compile(r"如果|假如|假设|要是|是否|要不要|谁说|[你他她]说|听说|原话|转述|不是说|没说|我说的是|不一定|不应该|不允许|不可以|别再|请勿|不许")


def anchors_match(hints, left, right):
    return any(left.endswith(a) and right.startswith(b) for a,b in hints)


def joint_terms(editor,words,marks,actions,probs,confidence):
    """Compare complete spelling hypotheses against copying the same span.

    Use an observed local context and require support at *each* edited
    position. A forced output never competes with a different predicted word.
    """
    for i,tok in enumerate(words):
        for bad,good in editor.confusions.get(tok,()):
            end=i+len(bad)
            if words[i:end]!=list(bad) or any(marks[i:end-1]) or any(a==DELETE for a in actions[i:end]):
                continue
            changed=[(i+j,c) for j,c in enumerate(good) if bad[j]!=c]
            if len(changed)<2 or any(actions[k] not in (BLANK,c) or c not in editor.ids for k,c in changed):
                continue
            if not any(actions[k]==c for k,c in changed) or all(actions[k]==c for k,c in changed):
                continue
            hints=editor.anchors.get(good,())
            if not any("".join(words[max(0,i-len(a)):i]).endswith(a)
                       and "".join(words[end:end+len(b)]).startswith(b)
                       and not any(marks[max(0,i-len(a)):end+len(b)-1])
                       for a,b in hints):
                continue
            odds=1.
            for k,c in changed:
                score=float(probs[k,editor.ids[c]])
                if score<.15:
                    break
                odds*=score/max(float(probs[k,0]),1e-8)
            else:
                if odds>=25:
                    for k,c in changed:
                        actions[k]=c
                        confidence[k]=odds/(1+odds)


def substitutions(editor, words, marks, predicted, prob):
    """Allow only a complete, locally corroborated substitution in a single clause."""
    accepted=set()
    # A previously accepted high-confidence right-hand term may provide
    # a neighbouring clue. Do not let two unconfirmed edits validate each other.
    for i in reversed(range(len(words))):
        src=words[i]
        if src not in editor.confusions:
            continue
        for bad,good in editor.confusions[src]:
            j=i+len(bad)
            if words[i:j]!=list(bad) or any(marks[i:j-1]) or any(t==DELETE for t in predicted[i:j]):
                continue
            changes=[i+k for k,(a,b) in enumerate(zip(bad,good)) if a!=b]
            if not changes or not all(predicted[k]==good[k-i] for k in changes):
                continue
            a,b=i,j
            while a>max(0,i-12) and not marks[a-1]:
                a-=1
            while b<min(len(words),j+12) and not marks[b-1]:
                b+=1
            left,right="".join(words[a:i]),"".join(words[j:b])
            if bad in ("的","地","得"):
                # A single character can change the meaning of a verb. Only
                # admit a strong prediction between two recognised phrases.
                if (float(prob[i])>=.97 and any(good==tag and left.endswith(lhs) and right.startswith(rhs)
                                                for tag,lhs,rhs in editor.grammar)):
                    accepted.add(i)
                continue
            if anchors_match(editor.preserve.get(bad,()),left,right):
                continue
            if bad=="服务区" and re.match(r"的?(?:位置|地址|地图|停车|厕所|出入口|出口|加油|指示|餐厅)",right):
                continue
            hints=editor.anchors.get(good,())
            strong=anchors_match(hints,left,right)
            if not strong and j in accepted:
                candidate="".join(predicted[k] if k in accepted and prob[k]>=.97 else words[k] for k in range(j,b))
                strong=anchors_match(hints,left,candidate)
            weak=anchors_match(hints,re.sub(r"(?:的|系统|已经)$","",left),re.sub(r"^(?:的|已|还|都|将|又)","",right))
            topic=any(a in left or a in right for a in DOMAIN.get(good,()))
            score=min(float(prob[k]) for k in changes)
            if bad in editor.ambiguous:
                if bad=="越大" and (not strong or right.startswith("越") or left.endswith(("越","越小","越高"))):
                    continue
                if bad in ("重视","重拾") and topic and re.match(r"[零一二三四五六七八九十几多\d]+[次遍回]",right):
                    strong=True
                # Don't silently turn one valid instruction into another.
                if bad in ("重置","重新","重心","同时","同事","重拾","充实","从事","重视") and not strong:
                    continue
                if bad in ("分之","帐号","设备","本版","软键","调适","图表","纪录","相应","从新","时间") and not strong:
                    continue
                threshold=.53 if strong else .78 if weak else .88 if topic else .992
            else:
                threshold=.50 if strong else .64
            if score>=threshold:
                accepted.update(changes)
    return accepted


def safe_cut(words, marks, start, end):
    """Filter questionable deletions, including deliberate repetition and conditional speech."""
    span="".join(words[start:end])
    left="".join(words[max(0,start-16):start])
    right="".join(words[end:end+24])
    if not right or ENDING.search(span+right[:4]) and not right.startswith(span):
        return False
    if re.fullmatch("额+",span) and ((start and not marks[start-1]) or not marks[end-1]):
        return False
    if right.startswith(span):
        last=min(len(words)-1,end+end-start-1)
        lead=span.startswith(("我想","我希望","我们要","我打算","我的意思","我准备","请帮","我需要","请问","麻烦","接下来"))
        if ALERT.search(left+span) or marks[last].strip()=="！" or (marks[end-1] and marks[last] and len(span)<5 and not lead):
            return False
        if marks[end-1] and left.endswith(("叫作","称作","叫做","取名","指的是","称为","叫","是","在于","都是")):
            return False
        if marks[end-1] and right[len(span):].startswith(("的原因","的目的","的好处","的结果","为什么","是不是","指的是")):
            return False
        if (marks[end-1] and not lead and start>0 and len(span)<=4 and
                (left.endswith(("是否","有没有","会不会","能否","还没","能不能","对不对")) or
                 right[len(span):].startswith(("就","才","也要","以后","之后","之前","的话","时再","还得")))):
            return False
    elif REPAIR.search(span) or "对" in span:
        if KEEP.search(left[-9:]) or SAFETY.search(left[-8:]+span+right[:4]):
            return False
        if right.startswith(("焦","齐","等的","的","你","他","让","请别","可以","原来","为什么","可能","需要","的话","能不能","会不会","就","该","吧","再看","先别")):
            return False
        if right.startswith(("没","别","否","请勿","未","不","禁止","撤销","取消","停止")):
            return False
    return True


def echoed_verb(words,marks,start,end,confidence):
    """Require a confidently deleted span, a repair cue and an exact repeated verb.

    Only an already predicted contiguous deletion qualifies. In particular, do
    not fill gaps in the model's deletion mask or search for the next value.
    """
    if end>=len(words) or end-start>22 or float(confidence.min())<.80 or float(confidence.mean())<.94:
        return False
    span="".join(words[start:end])
    left="".join(words[max(0,start-24):start])
    right="".join(words[end:end+20])
    match=ECHO.search(span)
    if not match or not match.start() or not right:
        return False
    old,verb=span[:match.start()],span[match.end():]
    if not verb or not left.endswith(verb) or not ECHO_VERB.fullmatch(verb) or len(old)>10:
        return False
    if any(m in ("！","？","；","：") or "\n" in m for m in marks[start:end]):
        return False
    if (REPORT.search(left) or KEEP.search(left[-12:]) or MODAL.search(left[-10:]) or
        SAFETY.search(left+span+right[:6]) or QUALIFIED.search(left+span+right[:8]) or
        re.search(r"[没未不否？]|[A-Za-z]",old+verb) or ACTIONS.search(span) or ACTIONS.match(right)):
        return False
    # A judgement or conditional clause is not a spoken revision.
    if (right.startswith(("不","没","再看","如果","别","请勿","哪","对","会","应该","就","是否","让","所","的","为什么","什么","可以","才"))
            or re.search("也不对|也不行|也错|就一定|对吗|难道|对不对|的话",right[:12])):
        return False
    if match[0]=="应该是" and len(verb)<2:
        return False
    if NUMERIC.search(old) or NUMERIC.match(right):
        day=r"(?:周|星期)[一二三四五六日天]"
        if re.fullmatch(day,old) and re.match(day,right):
            return match[0] not in ("应该是","等一下还是","等等还是")
        a,b=COUNTED.fullmatch(old),COUNTED.match(right)
        return bool(a and b and a[2]==b[2] and a[1]!=b[1] and
                    match[0] in ("不对","我说错了","口误","说错了") and
                    not right[b.end():].startswith(("号","码","的","里","中的","之前","之后")))
    return True


def extra_repair(words,start,end):
    """Narrow extensions for a restated slot. Always requires the model's full deletion span."""
    if end>=len(words):
        return False
    left="".join(words[max(start-10,0):start])
    span="".join(words[start:end])
    tail="".join(words[end:end+14])
    verb=HEAD.search(left)
    cue=REPAIR.search(span)
    if not cue or not cue.start() or not tail or len(span)>24:
        return False
    old,restart=span[:cue.start()],span[cue.end():]
    # A restart may repeat a whole subject and verb on one side of the
    # predicted deletion span. Accept only exact repetition of that context.
    if restart and len(restart)>=2 and HEAD.search(restart):
        if left.endswith(restart):
            restart=""
        elif old.startswith(restart) and len(old)>len(restart):
            verb=HEAD.search(restart)
            old=old[len(restart):]
            restart=""
    if not verb:
        return False
    if restart and restart not in (verb[0],"是","改成","改为"):
        return False
    if MODAL.search(old+restart) or ACTIONS.search(span) or re.search(r"[不没未怎否问]|[a-zA-Z]",old+restart):
        return False
    if tail.startswith(("吗","么","话","以后","这样","不好","这个","了","因为","先","后","都","对","才","也","有点","请")):
        return False
    if NUMERIC.search(old):
        same=UNIT.match(old)
        if same and tail.startswith(same[0]) and not NUMERIC.search(old[same.end():]) and len(old)>same.end():
            return cue[0] in ("不对","说错了","哦不","口误","我说错了")
        if cue[0] not in ("不对","不对不对","我说错了","口误","说错了"):
            return False
        a,b=UNIT.fullmatch(old),UNIT.match(tail)
        if a and b:
            return a[2]==b[2] and a[1]!=b[1]
        return bool(re.fullmatch(r"(?:周|星期)[一二三四五六天日]",old) and
                    re.match(r"(?:周|星期)[一二三四五六天日]",tail))
    return (not NUMERIC.match(tail) and not ACTIONS.match(tail) and
            (restart==verb[0] or len(old)<=5 and cue[0] in ("不对","说错了","口误","我是说")))


SPOKEN_CUE = re.compile(r"不对(?:我是说|不对)?|我?说错(?:了|啦)(?:啊|是)?|口误|[哦噢啊阿奥]不|等(?:等|一下)还是|呃不对|我是说")
ALTERNATIVES = re.compile(r"也(?:太|不|没|行|难|小|大|贵|差|高|低|短|长|热|冷)|仍然|同样|都不|也有问题|也一样|也得|才对吗|就一定|对不对|怎么办|是否合适")
LATENT_NEGATION = re.compile(r"不(?:同意|应该|可以|需要|考虑|允许|支持|建议|是|必|能)|尚未|请勿|别再|不许|不要|从没|并没|并非|禁止|没说|不用")
REV_VERB = re.compile(r"(?:先|再|想|统一|暂时|准备|还是)?(?:"+TRANSITIVE+
                      r"|搬到|摆在|下车到|转到|预定|预订|到|订购|写在|要用|选定|挪到|约|通知|告诉|设置成|设置为|用上|试试|改用|移到|搬进|放进|送给|挑|联系|请|让|带到|定|给|做|看|往|吃点|穿|乘|坐|选个|买点|拿到|去找)")


def preserve_restart(words,marks,actions):
    """Narrow a contiguous deletion to keep a repeated head or new object.

    The model can include both instances of a verb in its deletion. Only
    retract predicted deletions, never enlarge them or invent a word.
    """
    start=0
    while start<len(words):
        if actions[start]!=DELETE:
            start+=1
            continue
        end=start+1
        while end<len(words) and actions[end]==DELETE:
            end+=1
        span="".join(words[start:end])
        cue=SPOKEN_CUE.search(span)
        if (cue and cue.start()>0 and cue.end()<len(span) and len(span)<=25 and
                end-start==len(span) and not any(m in ("？","！","；") for m in marks[start:end])):
            old,restart=span[:cue.start()],span[cue.end():]
            left="".join(words[max(0,start-16):start])
            if (len(restart)>=2 and len(old)>len(restart) and old.startswith(restart)
                    and HEAD.search(restart) and not left.endswith(restart)):
                actions[start:start+len(restart)]=[BLANK]*len(restart)
            elif not left.endswith(restart):
                for n in range(len(restart)-1,0,-1):
                    echo,overrun=restart[:n],restart[n:]
                    if (left.endswith(echo) and REV_VERB.fullmatch(echo) and
                            (old.startswith(overrun) or
                             len(overrun)>=2 and old.startswith(overrun[:-1]) and overrun[-1]==echo[-1])):
                        actions[end-len(overrun):end]=[BLANK]*len(overrun)
                        break
        start=end


def parallel_judgment(words,marks,start,end):
    """An attached 不对 can be a predicate. Look only at the next clause."""
    # Inspect token indices. A foreign word can occupy several characters.
    cue=next((i for i in range(start+1,end-1)
              if words[i]=="不" and words[i+1]=="对"),None)
    if cue is None or marks[cue-1] or marks[cue]:
        return False
    # Count from the cue, not the end of the deletion. The latter can
    # include the verb introducing the second item under discussion.
    for i in range(cue+2,min(cue+17,len(words))):
        if words[i] in ("也","亦") and words[i+1:i+2]!=["许"]:
            return True
        if marks[i]:
            break
    return False


def spoken_decision(words,marks,start,end,prob,previous):
    """Veto contrasts and reported speech before accepting network-proposed repairs.

    A high probability never expands a proposed deletion across a skipped
    character. Keep both alternatives for sensitive changes.
    """
    if end>=len(words):
        return False
    span="".join(words[start:end])
    after="".join(words[end:end+22])
    left="".join(words[max(0,start-24):start])
    strong=float(prob.min())>=.80 and float(prob.mean())>=.94
    if words[start:end]==words[end:end+(end-start)]:
        if (marks[end-1] and not left.endswith(("嗯","呃")) and
                (ALERT.search(span+left) or after[len(span):].startswith(("说明","之后就","之前先","的意思")))):
            return False
        if previous:
            return True
        if (span in ("可以","需要","应该","还要","还有","准备","打算","打听","觉得")
                and start>0 and not marks[start-1] and not marks[end+1]
                and float(prob.min())>=.50 and float(prob.mean())>=.70
                and len(after)>=5 and not ALERT.search(left) and safe_cut(words,marks,start,end)):
            return True
        # Avoid throwing away numerals, exhortations or sentence-final emphatic repeats.
        return bool(strong and 3<=end-start<=15 and safe_cut(words,marks,start,end)
                    and not (marks[end-1] and marks[2*end-start-1])
                    and not NUMERIC.search(span.replace("一下","").replace("一声",""))
                    and not re.search(r"[A-Za-z]|不|别|没|未|请勿|禁止|拒绝",span)
                    and not ACTIONS.search(span) and not ALERT.search(left+span)
                    and len(after)>len(span)+1)
    cue=SPOKEN_CUE.search(span)
    if not cue:
        return previous
    if cue[0]=="不对" and parallel_judgment(words,marks,start,end):
        return False
    # Only evaluate the immediate exchange, so an unrelated instruction in
    # the following sentence does not become evidence for a deletion.
    follow=end
    while follow<len(words) and follow<end+14:
        follow+=1
        if marks[follow-1] in ("。","！","？","；"):
            break
    tail="".join(words[end:follow])
    old,verb=span[:cue.start()],span[cue.end():]
    if (not old or not tail or REPORT.search(left[-16:]) or LATENT_NEGATION.search(left[-12:]) or
            QUALIFIED.search(left[-16:]+span+tail[:6]) or SAFETY.search(left[-9:]+span+tail[:4]) or
            ALTERNATIVES.search(tail) or re.search("门牌号|汇款|联系方式|收件地址|银行|收货人|账号",left+span) or
            re.search("别下单|别急着|先不要买|再核对|待确认",after[:14])):
        return False
    if verb and old.startswith(verb) and HEAD.search(verb) and not left.endswith(verb):
        return False
    if previous:
        return True
    if (not strong or not verb or not left.endswith(verb) or not REV_VERB.fullmatch(verb)
            or len(old)>11 or any(x in ("？","！","；","：") or "\n" in x for x in marks[start:end])
            or not safe_cut(words,marks,start,end) or re.search(r"[不没否未]|[A-Za-z]",old+verb)
            or MODAL.search(old) or ACTIONS.search(span) or ACTIONS.match(after)
            or re.match(r"不|才|就|的话|会|应该|哪|什么|也|让|到底|都|别|太|没|问题|对吗|怎么",tail)):
        return False
    if NUMERIC.search(old) or NUMERIC.match(after):
        # Restrict numeric changes to previously checked units and days.
        return False
    return bool(len(tail)>=2 and not tail.startswith(old))


def approve(editor,words,marks,actions,probs,evidence):
    confidence=probs.max(-1)
    if editor.edition in ("0.4","0.5","0.6"):
        preserve_restart(words,marks,actions)
    joint_terms(editor,words,marks,actions,probs,confidence)
    approved=substitutions(editor,words,marks,actions,confidence)
    if editor.edition in ("0.5","0.6"):
        from utterance import corrections
        approved.update(corrections(editor,words,marks,actions,confidence))
    if editor.edition=="0.6":
        from clause_policy import context
        context(editor,words,marks,actions,confidence,approved)
    waive=set()
    i=0
    while i<len(words):
        if actions[i]!=DELETE:
            if i not in approved:
                actions[i]=BLANK
            i+=1
            continue
        end=i+1
        while end<len(words) and actions[end]==DELETE:
            end+=1
        p=confidence[i:end]
        segment="".join(words[i:end])
        left="".join(words[max(0,i-24):i])
        right="".join(words[end:end+20])
        guarded_cue=REPAIR.search(segment) and not right.startswith(segment)
        blocked=guarded_cue and (REPORT.search(left[-16:]) or QUALIFIED.search(left[-16:]+segment+right[:6])
                                  or re.search(r"也不对|也不行|就一定|对不对|没说一定",right[:12]))
        allow=(not blocked and float(p.min())>=.50 and float(p.mean())>=.76
               and ((safe_cut(words,marks,i,end)
                     and (evidence(words,marks,i,end) or extra_repair(words,i,end)))
                    or echoed_verb(words,marks,i,end,p)))
        if editor.edition in ("0.4","0.5","0.6"):
            allow=spoken_decision(words,marks,i,end,p,allow)
        if not allow:
            actions[i:end]=[BLANK]*(end-i)
        else:
            waive.update(range(i,end))
        i=end
    if editor.edition in ("0.5","0.6"):
        from utterance import align
        align(words,marks,actions,probs,waive)
    if editor.edition=="0.6":
        from clause_policy import reconcile
        reconcile(words,marks,actions,probs,waive)
    return waive


def check_facts(words, result, waived, marks=None):
    src="".join(words)
    # A recognized pause after an interjection can otherwise synthesize
    # the modal 不用 or 不要 when token punctuation is stripped.
    spoken="".join(w+("，" if marks and i in waived and i>0 and w=="不" and
                      words[i-1] in ("啊","哦","噢") and marks[i] in ("，","。") else "")
                   for i,w in enumerate(words))
    kept="".join(t for i,t in enumerate(words) if i not in waived)
    # Redundant identical restarts may contain a negation. No new or
    # unaccounted polarity, identifier or high-impact operation is acceptable.
    return (PRESERVE_SIG.findall(kept)==PRESERVE_SIG.findall(result)
            and MODAL.findall(kept)==MODAL.findall(result)
            and ACTIONS.findall(src)==ACTIONS.findall(result)
            and all(t in result for t in MODAL.findall(spoken)))


def paragraphs(text,conversation=False):
    """Split at existing sentence ends only. Never fabricate a sentence to meet a size target."""
    if len(text)<95 or "\n" in text:
        return text
    units=re.findall(r"[^。！？]+[。！？]+|[^。！？]+$",text)
    if len(units)<3 or "".join(units)!=text:
        return text
    n=len(units)
    # Minimise raggedness, prefer natural topic changes, keep questions with short answers.
    cost=[0.]+[float("inf")]*n
    prev=[0]*(n+1)
    for i in range(n):
        size=0
        for j in range(i+1,n+1):
            size+=len(units[j-1])
            if size>190 and j>i+1:
                break
            penalty=.34+((size-(88 if conversation else 104))/80)**2
            if size<34:
                penalty+=1.8
            if j<n:
                next_text=units[j].lstrip()
                if TOPIC.match(next_text):
                    penalty-=1.34 if conversation else 1.0
                elif conversation:
                    # A new question may open the next exchange. Keep short
                    # follow-up questions and explicit answers with their lead-in.
                    if (next_text.endswith("？") and len(next_text)>=12 and
                            not next_text.startswith(("那","所以","还是","为什么","可以吗","是不是"))):
                        penalty-=.53
                    if re.match(r"^(?:对了[，。]|说到|换句话说|接着说|我们再|回到|再来说|第二个问题|还有一件|谈到|然后说|下面讲|关于|再讲讲)",next_text):
                        penalty-=1.05
                    if re.match(r"^[^，。！？]{2,10}(?:这部分|这一块|这方面|的时候|方面)[，。还要]",next_text):
                        penalty-=.68
                if CONTINUE.match(next_text) and not (conversation and next_text.startswith("对了，")):
                    penalty+=1.
                if units[j-1].endswith("？"):
                    penalty+=1.35
                if next_text.startswith(("对，","不，","是的","不是","没有","好的")):
                    penalty+=1.2
            value=cost[i]+penalty
            if value<cost[j]:
                cost[j],prev[j]=value,i
    blocks=[]
    while n:
        blocks.append("".join(units[prev[n]:n]))
        n=prev[n]
    return "\n\n".join(reversed(blocks))


def document(text, edit, conversation=False):
    # Treat existing line breaks as authorial. Avoid touching code, lists, quotations
    # and numeric expressions that would lose information during tokenisation.
    if not text.strip() or not re.search("[一-鿿]",text):
        return text
    if QUOTE.search(text) or "\x60\x60\x60" in text or "~~~" in text:
        return text
    parts=re.split(r"(\r\n|\r|\n)",text)
    if len(parts)>1 and any(STRUCTURED.search(p) for p in parts[::2]):
        return text
    for i in range(0,len(parts),2):
        line=parts[i]
        if not line.strip() or STRUCTURED.search(line):
            continue
        body=line.strip()
        value=edit(body)
        if value and (value!=body or len(parts)==1):
            prefix=line[:len(line)-len(line.lstrip())]
            suffix=line[len(line.rstrip()):]
            parts[i]=prefix+(paragraphs(value,conversation) if len(parts)==1 else value)+suffix
    return "".join(parts)
