"""Opt-in local speech repair. Never execute, infer or synthesize new user actions."""
from dataclasses import dataclass
from difflib import SequenceMatcher
import re
import release17
import spoken17 as grammar
from judge18 import scores

# Quotes, uncertain options and independently mentioned objects are protected.
HARD=re.compile(r'["“”‘’「」『』《》？?\x60\\@]|https?://|逐字|原话|原文|原句|照着|照念|照抄|原封|(?<!保持)原样|保留.{0,8}(?:两|过程|改口|原)|'
                r'一字|转述|他说|她说|你说|说过|说的是不是|听说|说法|谁说|谁的|举例|假设|引号|台词|例子|例句|'
                r'如果[^，。]{0,8}说错|没有说错|没说错|没记错|不是说|只能说|我没说|提到|提议|原计划|前后都|记录下|'
                r'两种|两个都|两份都|都得|都要(?=[，。！？,！\s]|$)|都能|也可以|都行|也行|都留|可以都|两边|一起|另外|各自|并且|'
                r'不一定|没定|再想想|没想好|再考虑|待定|没决定|没确定|不确定|准不准|好像|怎么办|说不准|还是说|'
                r'要不要|对不对|好不好|能不能|行不行|是不是|可不可以|或者|没准|可能|分别|也要|也来|再加|再来|'
                r'到底|有可能|看情况|备选|不会吧|不要改|别改|保密|私密|隐私|密码|验证码|证件|手机号码|电话号码|'
                r'账户|账号|帐号|转账|付款|支付|银行|汇款|扣款|退款|定金|金额|报价|借款|工资|剂量|处方|用药|'
                r'药量|药片|吃药|毫克|微克|胰岛素|手术|[¥￥$]|块钱|元钱|[0-9零一二三四五六七八九十百千万两]元|身份证|'
                r'同意|签署|签约|批准|发布|执行|运行命令|清空|删除|注销|永久|密钥|密件|权限|授权|收款|下单|生产环境|'
                r'公开|合同编号|签名|订单号|不对(?:称|应|表|劲|的话|时|外|齐|头|路|付|等|焦|比|版|你|他|她|我)')
NEG=re.compile('不要|不用|不能|不必|不许|没|不|未|别|取消|拒绝|必须|禁止|勿|无需|无权|否认')
WEAK=re.compile('等一等|等一下|等会儿?|等等|等下|稍等|算了')
FILL=r'(?:哦|啊|噢|哎呀|哎|嗯|呃|诶|唉|欸|呀|唔|抱歉|不好意思|对不起)'
SLIP=(r'(?:(?:我|咱)?(?:刚才|刚刚|刚|又|前面|这次|之前)?(?:把)?(?:这个|那个)?'
      r'(?:先后|时间|日期|主语|顺序|地点|名字|站名|位置|左右|方向|对象|人名|人|单位|数量|天数|颜色|内容|号码|称呼|姓|价格|上下|大小|前后)?'
      r'(?:记|说|搞|念|选|弄|报|读|看|写|拿|听|讲|算|数|打|填|指|想|排|喊|传|叫|认)?'
      r'(?:反了|混了|错了|岔了|差了|串了|漏了|倒了|颠倒了|颠倒啦|花眼了|搞混了|嘴瓢了|口误了?)|'
      r'说错|更正(?:一下|一次)?|纠正(?:一下)?|应该说|我是说|不不不?|也?不对(?:不对)?|不是|不|我改口|改口|换一下|改一下|'
      r'我收回(?:刚才)?(?:那|这)句话|(?:我)?刚才?说的不算|我重新说|重说一遍|我想起来了|瞧我这嘴|'
      r'(?:我|让我)?(?:又|重新|再)?(?:数|查|看|想|核实|核对|确认|算|翻)了(?:下|一下|一遍))')
SEP=r'[，,；;、。\s]{1,4}'
MARK=re.compile(rf'{SEP}(?:(?:{FILL}|{WEAK.pattern})[，,、 \t]{{0,2}}){{0,3}}'
                rf'(?P<cue>{SLIP}|{WEAK.pattern}|改成|换成|改为|(?:最后|最终)(?:决定|定了))'
                rf'(?:{SEP}(?:{FILL}|{SLIP})){{0,2}}{SEP}')
INLINE=re.compile(rf'(?P<prefix>{SEP})(?P<tag>{FILL}?(?:换成|改成|改为|应该说|改口|我改口|更正为)|'
                  rf'{FILL}(?:我)?(?:还是|最后|最终)(?=用|要|选|定|换|改|买|去|写|拿)|我(?:最后|最终)(?:决定|选择)|(?:哦|啊|哎|诶|呃)不对)(?=[一-鿿0-9])')
CONTROL=re.compile('(?:错|反|岔|颠倒|混|口误|不算|撤回|更正|纠正|改口|我是说|不对|重说|收回|改成|换成|改为|应该说|嘴瓢|最后|最终|不是|^不$)')
LEAD=re.compile(r'^(?:我想说的是|最后定了|重新|更正为|应该(?:是|为)?|正确的是|其实是|得是|我是说|那就|还是|换成|换为|'
                r'改成|改为|应该改到|改到|改在|换到|改用|改回|最终|最后|我选|定为|改口|是|得(?=留|拿|买|订|给)){0,4}')
TRAIL=re.compile(r'(?:才对了?|才是对的|才准确|才是真的|才是正确的)$')
PART=re.compile(r'(?:就够了?|就可以了?|就好了?|就行了?|就成了?|才够|吧|即可|才坐得下|才够用|就行啦|才放得下)$')
BREAK=re.compile('[，,。！!；;、\n]')
BAD_NEXT=re.compile('^(?:再来|再加|另外|同时|还要|也要|而是|我再|先问|但是|可是|所以|因为|如果|只要|不够|等到|还有|接着|然后|问题|得先|等我|对方|错误|是指|怎么|为什么|哪|等一下|有问题|说的是|要不|也|和|跟着|还要|可以|以后|这句话|下一|再说|一起|另一个|不行)')
VERBS=sorted(set(('''约到 预约 联系 选择 设成 订购 放在 搬到 寄给 寄到 交给 发给 拿给 递给 送给 送到 转给 还给 借给 交到 给到 参加 留给 填写 抄送给 排在 负责 交由 交到 站在 算作 选用 放到 约在 订在 定在 预订 挪到 导出成 换成 调到 设置为 改为 设为 安排在 选择 拿到 写成 换到 提醒 告诉 通知 准备 叫做 预留 点个 买个 约个 请 让 由 给 要 交 叫 添 借 传 带 递 交 写 订 约 找 拿 选 做 喝 吃 用 装 点 开 穿 读 买 练 听 写 看 称 留 出 打 接 选 摆 放 去 报 送 取 烧 坐 搭 设 拍 挂 学 讲 印 倒 晾 进 出 加 走 往 到 从 在 换 剪 选 骑 停 洗 拿 住 写 分 来 填 是''').split()),key=lambda v:(-len(v),v))
VERB=re.compile('|'.join(VERBS))
PEOPLE=re.compile(r'(?:[小老阿][一-鿿]|[一-鿿]{1,3}(?:老师|师傅|经理|女士|先生|同事|主任|律师|医生|教授|大夫|同学|姐|哥|叔|婶|工|姨|总|队长))')
PRONOUN=re.compile('我们|你们|他们|她们|他|她|我|你|咱|您')
DAY=rf'(?:{grammar.DAY}|周末|今晚|今早|明早|明晚|后天|昨晚|昨早|(?:上|下)?个月(?:底|初)|月底|月初)'
VALUE=re.compile(rf'{DAY}(?:{grammar.PERIOD})?|{grammar.CLOCK}|{grammar.PERIOD}|'
                 rf'(?:第|初)?(?:{grammar.DEC}|半)(?:年|月|号|日|个|条|张|台|杯|份|把|趟|辆|箱|位|本|段|天|小时|分钟|秒|页|斤|米|升|次|门|套|件|支|袋|盘|根|回|折|碗|双|排|组|只|场|桶|桌|盒|瓶|包|卷|打|格|封|朵|串|碟|罐|点|床|层|站|路|节|轮|块|盆|米|幅|颗)(?:半)?')
DIRECTION=re.compile('右转|左转|向右|向左|向上|向下|往左|往右|往前|往后|左侧|右侧|外侧|内侧|正面|背面|反面|上面|下面|左边|右边|后面|前面|前边|后边|楼上|楼下|上层|下层|上铺|下铺|靠窗|靠里|里边|外边|南门|北门|西门|东门|南口|北口|西口|东口|上方|下方|左手|右手')
TINY=re.compile('^([一-鿿a-zA-Z0-9]{1,12})$')
NUMBER=re.compile('[零一二三四五六七八九十百千万亿两半0-9]')
RESERVED=re.compile('的|给|和|与|有|从|被|再|才|后|要|必须|而|但是|还有|又|会|先|以后|之前|然后|人家|因为|如果|要是|或者|都|直到|只有|只能|先别|一起|每个|各|至|到')
REPORTED=re.compile(r'(?:同事|师傅|老师|经理|先生|女生|同学|阿姨|小[一-鿿]|老[一-鿿]|别人|家人|对方|领导|老板|客户|教练|姐姐|妈妈|爸爸|弟弟|朋友)(?:刚才|本来|又|也)?(?:说|讲|告诉|问)')
TASK=re.compile('负责|代领|签收|带|去|来|拿|帮|登记|提醒|到|叫|参与|给|确认|递|送|寄|发|接|开|主持|参加|处理|审核|值班|跑|打|说|演|讲|浇|排|领|搬|统计|收|取|买|管|安排|整理|装|写|还|检查|做')
REPETITION=re.compile(r'([一-鿿]{2,5})\1')


@dataclass(frozen=True)
class Choice:
    begin:int
    end:int
    replacement:str
    weight:float


def value_slots(x,y):
    """Match units including any repeated prefix and the remaining predicate."""
    if not y:
        return
    a=list(VALUE.finditer(x))
    b=list(VALUE.finditer(y))
    if len(b)==1:
        offered=b[0]
        lead,tail=y[:offered.start()],y[offered.end():]
        def kind(m):
            s=m[0]
            if re.match(DAY,s):
                return 'day'
            if re.match(grammar.CLOCK,s):
                return 'time'
            return re.sub('[第零一二三四五六七八九十两0-9半.]+','',s)
        old=[m for m in a if kind(m)==kind(offered) and (not lead or x[:m.start()].endswith(lead))]
        if len(old)==1:
            p=old[0]
            right=x[p.end():]
            if tail and not right.startswith(tail):
                return
            new=offered[0]
            if kind(p)=='day' and p[0].startswith(('下','上','本')) and new.startswith(('周','星期','礼拜')):
                new=p[0][:1]+new
            if kind(p)=='time' and (hour:=re.match(grammar.PERIOD,p[0])) and not re.match(grammar.PERIOD,new):
                new=hour[0]+new
            if p[0].startswith('第') and not new.startswith('第'):
                new='第'+new
            if p[0]!=new:
                yield Choice(p.start(),p.end(),new,6.5)


def suggestions(x,y,tag):
    if not y or BAD_NEXT.search(y) or len(y)>40:
        return
    # A restated operation with explicit polarity must repeat every other character.
    if NEG.search(y) or NEG.search(x):
        if ('反' in tag or '错' in tag) and y.startswith(('别','不要','不')) and not NEG.search(x):
            action=re.sub(r'^(?:别|不要|不)','',y)
            if len(action)>=2 and x.endswith(action) and not re.search('关闭|打开|禁止|允许|通知|发送|转给|发给',action):
                yield Choice(len(x)-len(action),len(x),y,7)
        return
    yield from value_slots(x,y)
    if DIRECTION.fullmatch(y):
        positions=list(DIRECTION.finditer(x))
        if len(positions)==1:
            a=positions[0]
            if a[0][-1]==y[-1] or a[0][0]==y[0]:
                yield Choice(a.start(),a.end(),y,6)
    if '反' in tag or '颠倒' in tag:
        # Keep the subject of the command, but permit an explicit reordering.
        for i in range(len(x)):
            if x[i:].startswith('先') and '再' in x[i:] and y.startswith('先') and '再' in y:
                parts=lambda v:sorted(t.removeprefix('去') for t in v[1:].split('再'))
                if parts(x[i:])==parts(y):
                    yield Choice(i,len(x),y,7)
    if not TINY.fullmatch(y):
        return
    if NUMBER.search(y) and not (DIRECTION.fullmatch(y) or PEOPLE.fullmatch(y)):
        return
    for a in VERB.finditer(x):
        verb=a[0]
        i=a.end()
        left=x[:i]
        old=x[i:]
        if not old or not TINY.fullmatch(old):
            continue
        repeat=next((v for v in (verb, '给' if verb.endswith('给') else '', '换' if verb in ('让','请','由') else '') if v and y.startswith(v)),None)
        new=y[len(repeat):] if repeat else y
        if not new or new==old:
            continue
        if verb in ('让','由','请','给','提醒','联系','交给','递给','寄给','发给','通知','叫','找','告诉','带','安排'):
            for k in (2,3,4,5):
                if len(old)<=k or not TASK.match(old[k:]):
                    continue
                size=next((n for n in range(min(len(new)-2,len(old)-k),-1,-1) if new.endswith(old[k:k+n])),0)
                name=new[:-size] if size else new
                if not (PEOPLE.fullmatch(name) and PEOPLE.fullmatch(old[:k]) or
                        len(name)==k==2 and (size or repeat) and not VERB.search(name) and not TASK.search(name)):
                    continue
                if not NUMBER.search(old[:k]+name) and not RESERVED.search(name):
                    yield Choice(i,i+k,name,5.5)
            if repeat and 1<=len(old)<=5 and 1<=len(new)<=5 and not (TASK.search(old) or TASK.search(new)):
                yield Choice(i,len(x),new,5)
            if PEOPLE.fullmatch(old) and PEOPLE.fullmatch(new):
                yield Choice(i,len(x),new,5)
        # Keep noun classifiers attached to their objects and protect dependent clauses.
        if (q:=VALUE.match(old)) and not NUMBER.search(new):
            old=old[q.end():]
            i+=q.end()
        if not old or NUMBER.search(old) or NUMBER.search(new) or ':' in x:
            continue
        if len(old)>len(new)+3 or len(new)>len(old)+5:
            continue
        if (re.search('一起|然后|再去|之后|之前|同时|就去|的话|才能|如果|要是|除非|一旦|才去|来接|通知|负责|代领|签收|发送|转给|付款|删除',old)
                or PRONOUN.findall(old)!=PRONOUN.findall(new)):
            continue
        if repeat and not new.startswith('再'):
            yield Choice(i,len(x),new,4.5)
        elif (len(old)<=6 and len(new)<=7 and not re.match('我|你|他|她|等|别|自己|那个|我们|用来|注意|有点|先|说的|又|也',new)
              and not re.search('着|到|着|过|了|再|先|给|和|与|后|才|就|然后|一起|还有',old)):
            if verb in ('请','叫','让','给','由','通知','找','提醒','交给','寄给','递给','发给') and TASK.search(old):
                continue
            if VERB.match(new) and new[0] not in '开打报看':
                continue
            weight=3.1 if verb in ('要','是','选','用','点','买','写','订','拿','加','叫做','来','来杯','晾') else 2.1
            yield Choice(i,len(x),new,weight)
    # Repair a complete noun phrase before an unchanged complement.
    if y.endswith(('的','那层','那边','这边','那里','这里','时候','之前','以后')):
        for b in re.finditer('的|那层|这层|那边|这边|那里|这里|时候|之前|以后',x):
            if not y.endswith(b[0]) or b.end()>14:
                continue
            v=VERB.match(y)
            if v and x.count(v[0])==1:
                yield Choice(x.index(v[0]),b.end(),y,4.3)
    if len(y)>=2 and not NUMBER.search(y):
        # The last two characters may be a classifier or the end of a location.
        m=re.search(r'([一-鿿])([个杯张本碗条盒件份壶支瓶套双辆台])([一-鿿]{1,5})$',x)
        if m and m[1] in '来给要选拿点换加带' and not VERB.match(y):
            yield Choice(m.start(3),len(x),y,4.2)
        if len(y)>=2 and y[-1] in '门口站路边楼店厅层屋房院室镇市县区村桌侧车杯茶饭号色桌台队课馆':
            for n in range(max(2,len(y)-1),min(6,len(y)+1,len(x))+1):
                if x[-1]==y[-1] and not RESERVED.search(x[-n:]) and not NUMBER.search(x[-n:]):
                    yield Choice(len(x)-n,len(x),y,2.5-.5*abs(n-len(y)))


def choose(editor,x,y,cue,weak):
    uniq={}
    for opt in suggestions(x,y,cue):
        if opt.begin<0 or opt.end>len(x) or opt.begin>=opt.end or not opt.replacement:
            continue
        candidate=x[:opt.begin]+opt.replacement+x[opt.end:]
        if (candidate==x or (REPETITION.search(candidate) and not REPETITION.search(x))
                or PRONOUN.findall(x)!=PRONOUN.findall(candidate) or
                candidate.endswith(('然后','给','让','换成','还有','并且','改成','的话'))):
            continue
        if weak and opt.weight<4.4 and not (x.endswith('的') and y.endswith('的')):
            continue
        if candidate not in uniq or uniq[candidate].weight<opt.weight:
            uniq[candidate]=opt
    if not uniq:
        return
    options=sorted(uniq.items(),key=lambda a:-a[1].weight)[:6]
    feats=scores(editor.semantic,[(z,v.begin,v.begin+len(v.replacement)) for z,v in options])
    ranked=[]
    for (z,v),(_,fluency,_,phone) in zip(options,feats):
        if fluency<-3 and v.weight<4.5:
            continue
        score=v.weight+.39*max(-4,min(4,float(fluency)))+.08*max(-3,min(3,float(phone)))
        ranked.append((score,z,v.weight))
    if not ranked:
        return
    ranked.sort(reverse=True)
    score,z,weight=ranked[0]
    if score<2.25 or (len(ranked)>1 and ranked[1][0]>score-.45):
        return
    return z,weight


def solve(editor,text):
    if not 5<=len(text)<=256 or HARD.search(text) or REPORTED.search(text):
        return
    if not MARK.search(text) and not INLINE.search(text) and not re.search('，不是[^，。]{1,12}，是',text):
        return
    # Exact short quote of the discarded value: “送到西门，不是西门，是南门”。
    denied=re.search(r'([，,])不是([一-鿿0-9]{1,10})[，,]是([一-鿿0-9]{1,10})(?=[，,。！!]|$)',text)
    if denied:
        prior=text[:denied.start()]
        if (prior.endswith(denied[2]) and not NEG.search(denied[2]+denied[3])
                and not NUMBER.search(denied[2]+denied[3]) and not VERB.match(denied[3])):
            return prior[:-len(denied[2])]+denied[3]+text[denied.end():]
        return
    source=INLINE.sub(lambda m:'，改成，',text)
    edits=0
    for step in range(4):
        hit=MARK.search(source)
        if not hit:
            break
        prefix,right=source[:hit.start()],source[hit.end():]
        raw=BREAK.split(prefix)[-1].strip()
        spoken=BREAK.split(right,1)[0].strip()
        tag=hit['cue']
        if not raw or not spoken or len(raw)>70 or len(spoken)>46:
            return
        lead=LEAD.match(spoken)[0]
        value=TRAIL.sub('',spoken[len(lead):].strip())
        post=PART.search(value)
        suffix=post[0] if post else ''
        value=value.removesuffix(suffix)
        if not value or BAD_NEXT.search(value) or value.startswith(('这句话','那个','等会','不对','不是','还要','有问题')):
            return
        if re.search('条件|如果|要是|假如|因为|除非|万一|一旦|即使|只要',right):
            return
        cutoff=0
        if re.search('如果|要是|除非|万一|一旦|只要',raw):
            cutoff=raw.rfind('就')+1
            if not cutoff:
                return
        clause=raw[cutoff:]
        weak=bool(WEAK.fullmatch(tag) and not lead)
        if weak and not (tag=='算了' or suffix or re.match('^(?:换|改)',spoken)):
            return
        if len(clause)<2 or not (weak or CONTROL.search(tag) or lead or '了' in tag):
            return
        choice=choose(editor,clause,value,tag,weak)
        if not choice:
            return
        repl,weight=choice
        # Judge the cue in the source, separately from fluency of the splice.
        if weight<4.2 or weak:
            a,b=hit.span('cue')
            conf=scores(editor.semantic,[(source,a,b)])[0,2]
            if conf<(-.5 if weak else -1.25):
                return
        if NEG.findall(clause)!=NEG.findall(repl) and weight<7:
            return
        source=prefix[:prefix.rfind(raw)]+raw[:cutoff]+repl+suffix+right[len(spoken):]
        edits+=1
    if (not edits or MARK.search(source) or grammar.CUE.search(source) or release17.LATE.search(source)
            or re.search('也别|也不要|都不要|还要换|再换|又换|重新换|先等等|没想好',source)
            or release17.UNRESOLVED.search(source)):
        return
    return source


def revise(editor,text):
    if not isinstance(text,str):
        raise TypeError('Expected a text draft')
    if not 5<=len(text)<=256 or REPORTED.search(text):
        return text,dict(revisionDeferred=1)
    if HARD.search(text):
        # Only a verbatim withdrawal to a non-destructive instruction can use the prior parser.
        if re.search('我收回(?:刚才)?[那这]句话[，,](?:先)?保留',text):
            value=release17.resolve(text)
            if re.fullmatch('(?:先)?保留[^，。；!?]{1,12}[。！]?',value) and not HARD.search(value):
                return value,dict(explicitRevision=1)
        return text,dict(revisionDeferred=1)
    previous=release17.resolve(text)
    if previous!=text:
        return previous,dict(explicitRevision=1)
    proposal=solve(editor,text)
    if proposal and proposal!=text:
        return proposal,dict(explicitRevision=1,rankedRevision=1)
    return text,dict(revisionDeferred=1)

