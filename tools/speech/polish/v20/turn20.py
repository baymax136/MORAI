"""Optional editing only. Resolve a correction against an untouched clause.
Never send this output to the faithful transcript or to the recognizer.
"""
import re
from collections import Counter
from difflib import SequenceMatcher
import resolvefields19 as base
from boundaries19 import STAKE,reserved
from audio18 import LITERAL

BLOCK=re.compile(r'原封|原话|原样|逐字|录音里|照读|不要改|别改|保留|引用|转述|重复一遍|举例|示范|台词|对话|故意|假设|假如|如果|万一|也许|要么|也可以|也能|不一定|或者|不确定|说不定|有可能|可能会|没定|没想好|没决定|再商量|不确定|不记得|没说错|没说反|还没确认|两种|都行|怎么|是不是|能不能|要不要|不同意|请勿|不得|禁止|不许|不能删|他提议|她提议|他说|她说|你说|有人说|没说要改|不对啊|不是说|并不是|听说|消息|据说|备用|备选|不行再|等确认|建议|想问|原定|比如|提醒我|要是|暂定')
CUE=re.compile(r'(?:[诶哦啊唉哎呃嗯]{0,2}(?:不对(?:不对)?|不是|不|反了|错了|口误|(?:我)?(?:刚才|刚刚)?(?:我)?(?:说|记|讲|念|报|写|弄)(?:错|反)了?|纠正一下|更正一下|改一下|等一下|等下|改口|收回这句|说反了|我们对调一下|顺序换一下|应该是|再来一遍|我没说清楚))')
FILL=re.compile(r'^(?:嗯|呃|唉|哎|诶|啊|哦){1,2}')
SEP=re.compile('[，,。]')
NUM=r'[零一二两三四五六七八九十百\d]{1,5}'
VALUE=re.compile(r'(?P<when>(?:上|下|这)?(?:周|星期|礼拜)[一二三四五六日天]|今[早晚天]|明[天早晚]|后天)|'
                 r'(?P<hour>'+NUM+r'点(?:半|一刻|三刻|整|'+NUM+r'分)?)|'
                 r'(?P<ordinal>第?'+NUM+r')(?P<unit>分钟|小时|秒钟|个人|厘米|公里|号机|毫秒|[张支套个份件人只台场本卷条盒杯次天辆袋位名把双桌秒排节段根届米层日号页趟组封瓶包箱章])')
PARTY=re.compile(r'(?:小.|老.|阿.|大.|.老师|.主任|.同学|我|你|她|他|我们|你们|他们|她们|姐姐|弟弟|哥哥|妹妹|爸爸|妈妈|舅舅|外婆|爷爷|奶奶|姥姥|[甲乙丙丁][组队班]|.{1,3}队)')
VERB=r'负责|安排|联系|介绍|通知|采访|主持|准备|守|收|送|跟|拍|念|带|找|讲|读|发|买|备|拿|给|等|叫|坐|借|拿|寄|开|去|到|做|吃|用|穿|放|订|上|选|写|交|接'
META=re.compile('不对|说错|记错|说反|换成|改成|改一下|改为|口误|更正一下|收回这句|纠正一下')
HIGH=re.compile('无需|不能|不必|不用|别|不要|不得|没有|不能|拒绝|只|没|除非|必须|从未|之前|之后|同意|前提')
RISK=('keepTerm','keepQuoted','verbatim','quoted','keepAddress','keepSpeaker','reported','reportedSpeech',
      'disputedIntent','keepQuotes','spellingReview','multipleSpeakers','unresolved','unsafeInput','crowded','speakerConflict')


def kind(m):
    return m['unit'] or ('time' if m['hour'] else 'day')


def same_slot(clause,new):
    """A bare number never attaches by proximity."""
    n=VALUE.fullmatch(new)
    if not n:return
    around=[m for m in VALUE.finditer(clause)if kind(m)==kind(n)]
    if len(around)!=1:return
    o=around[0]
    if bool(o[0].startswith('第'))!=bool(new.startswith('第')):return
    if o[0]==new or re.search('还是|分别|到$|至$|每$|或$|不少于|小于|超过|不到|至少|最多|[和及]$',clause[:o.start()]):return
    return clause[:o.start()]+new+clause[o.end():]


def entity(parts):
    """Apply an explicitly keyed amendment. Do not rewrite the other assignment."""
    if not 3<=len(parts)<=6:return
    first,second=parts[:2]
    if CUE.fullmatch(second) or HIGH.search(first+second):return
    tail=parts[2:]
    if CUE.fullmatch(tail[0]) or FILL.fullmatch(tail[0]):tail=tail[1:]
    if not tail:return
    new=FILL.sub('',tail[0])
    if len(tail)>1 and re.fullmatch(r'.{1,6}(?:照旧|保持不变|不变|不动)',tail[-1]):tail=tail[:-1]
    chosen=None
    if len(tail)==2:
        corr=re.fullmatch(r'(?:这个)?(.{1,8}?)(?:那份)?(?:我)?(?:说错了|念错了|口误|更正一下|记错了)',new)
        if not corr:return
        key=corr[1]
        value=re.sub('^是','',tail[1])
        if not value.startswith(key):value=key+'改成'+value
        new=value
    elif len(tail)>1:return
    correction=re.fullmatch('(.{1,8}?)(?:的那位|那个人|那个|那份|的)?(?:也)?(?:改成|换成|改为|改到|改|换)(.+?)(?:吧)?',new)
    if not correction:return
    key,value=correction.groups()
    if (first+second).count(key)!=1 or HIGH.search(new) or META.search(value):return
    i=0 if key in first else 1
    old=parts[i];a=old.index(key);z=a+len(key)
    if key in value or not value:return
    if key in ('他','她','你','我','这','那','前面','后面') or len(key)<2:return
    head,tail=old[:z],old[z:]
    if tail:
        if value.endswith(tail) and len(tail)>=2 and len(value)>len(tail) and len(value)-len(tail)<=4:
            chosen=old[:a]+value
        elif re.fullmatch('(?:寄|给|放给|交给|拿给).{1,6}',tail) and re.match('交?给',value):
            chosen=head+value
        elif new.startswith(key+'改') and tail[0]==value[0] and re.match('(?:'+VERB+')',value):
            chosen=head+value
        elif (slot:=same_slot(tail,value)):
            chosen=head+slot
        elif re.fullmatch(r'(?:小.|老.|阿.)',key) and PARTY.fullmatch(value):
            chosen=old[:a]+value+tail
        elif (m:=re.fullmatch('(?:(?:负责|也|先)?(?:'+VERB+'))(.{1,7})',tail)):
            if value.startswith(('去','由','把','给','让','交给','只')) or PARTY.fullmatch(value):return
            if value in parts[1-i] and len(value)<2:return
            chosen=head+tail[:m.start(1)]+value
        elif re.fullmatch('(?:寄|给|放给|交给|拿给).{1,6}',tail) and re.match('交?给',value):
            chosen=head+value
        elif (mv:=re.fullmatch('(?:由|让)?(.{1,4})(?:来)?('+VERB+')',value)) and mv[2] in tail:
            oldslot=re.fullmatch('(?:由|让)?(.{1,4})(?:来)?'+mv[2],tail)
            if oldslot:chosen=head+value
    else:
        if VALUE.fullmatch(value) and (slot:=same_slot(old,value)):
            chosen=slot
        elif (who:=re.fullmatch('(?:由|让)?(.{1,4})('+VERB+')',value)) and head.endswith(who[2]+key):
            chosen=who[1]+who[2]+key
        if re.fullmatch('(?:小.|老.|阿.|我)来做',value) and '负责' in old:
            chosen=value[:-2]+'负责'+key
        # The predicate, rather than the speaker, is named in the correction.
        if not chosen and a>=2 and re.fullmatch('(?:请|让)?(?:小.|老.|阿.|.{1,2}老师|.{1,3})(?:来|负责)?',old[:a]):
            if re.fullmatch('(?:[一-鿿]{2,3}|我|你|他|她)',value) and key not in value:
                lead=re.match(r'^(?:请|让)',old)
                verb='负责' if old[:a].endswith('负责')else ''
                chosen=(lead[0] if lead else '')+value+verb+key
    if chosen and chosen!=old:
        pair=[first,second];pair[i]=chosen
        return '，'.join(pair)


def replace_explicit(parts):
    for i in range(1,len(parts)-1):
        cue=FILL.sub('',parts[i])
        if not cue.startswith('不是') or len(cue)<3:continue
        old=cue[2:]
        if len(old)>8 or HIGH.search(old) or old in ('这个','那个','我','你','他','她'):continue
        stem='，'.join(parts[:i])
        if stem.count(old)!=1:continue
        val=re.sub('^(?:是|改成|换成|换)','',parts[i+1])
        if not 1<=len(val)<=9 or HIGH.search(val) or old in val or META.search(val):continue
        if any(META.search(s) or '改' in s for s in parts[i+2:]):continue
        if len(old)<2 or re.search('以前|以后|之前|之后|原来|的|说|要|应该|让|去|来|把|那|这',old):continue
        if val.startswith(('说','要','应该','让','把','还有','也','但','因为','想','而','又')):continue
        if val in stem and not VALUE.fullmatch(val):continue
        if VALUE.fullmatch(old) and not any(z[0]==old and z.start()==stem.index(old) for z in VALUE.finditer(stem)):continue
        if VALUE.fullmatch(old) and not (VALUE.fullmatch(val) and kind(VALUE.fullmatch(old))==kind(VALUE.fullmatch(val))):continue
        if old in parts[i+1:] or re.search('(?:从|和|或|至|还有)$',stem.partition(old)[0]):continue
        after=parts[i+2:]
        if after:after[0]=re.sub('^再补一句$','',after[0])
        return '，'.join(p for p in [stem.replace(old,val)]+after if p)


def ordered(parts):
    if len(parts)<3:return
    head=parts[0]
    current=head
    changed=0;cue=False
    for i,v in enumerate(parts[1:],1):
        if CUE.fullmatch(v) or FILL.fullmatch(v) or v in ('再想想','我想想'):
            cue=True;continue
        m=re.fullmatch('((?:最后(?:定在|改成|是|定)?|实际是|还是|改到|改成|改|换成|换到|是)?)(.+?)(?:就行了?|就够了?|吧|才对)?',v)
        if not m:return
        val=m[2]
        if not (cue or m[1] or v.endswith('才对') or i+1<len(parts) and CUE.fullmatch(parts[i+1])):
            if not changed or i!=len(parts)-1:return
            if META.search(v) or VALUE.search(v) or len(v)<4 or re.search('也|还是|换|改',v):return
            return current+'，'+v
        maybe=same_slot(current,val)
        if not maybe:
            # Recover the original object in "三份材料，呃，四份材料".
            if (n:=VALUE.match(val)) and current.endswith(val[n.end():]) and n.end()<len(val):
                maybe=same_slot(current,n[0])
        if not maybe:return
        current=maybe;changed+=1;cue=False
    if changed and not cue:return current


def restart(parts):
    for i in range(1,len(parts)-1):
        cue=parts[i]
        if not CUE.fullmatch(cue):continue
        a='，'.join(parts[:i]);b='，'.join(parts[i+1:])
        new=re.sub('^是(?=.{4})','',b) if not a.startswith('是') else b
        if META.search(a+b) or any(CUE.fullmatch(k) for k in parts[i+1:]):return
        if re.search(r'收回这句|这句不要',cue) and len(new)>=5:
            if a.startswith('你们') and '你们' not in new:return '你们'+new
            return new
        if re.search('等一下|等下',cue) and '还' in new:return
        left=a.replace('，','')
        right=new.replace('，','')
        if len(right)<4 or len(left)<4:return
        overlap=sum((Counter(left)&Counter(right)).values())
        if overlap<4 or overlap/min(len(left),len(right))<.59:return
        # Reordered clauses must account for every argument and qualifier.
        lost=''.join((Counter(left)-Counter(right)).elements())
        if i>=2:
            if re.search('，',b) and not re.sub('(?:[是的让再由刚才我了请要啊呢先把后也在坐])','',lost):
                if all(sum((Counter(p)&Counter(right)).values())>=2 for p in parts[:i]):return new
            return
        if not re.sub(r'[是的给让去做把再由请啊哎就先还跟来要]','',lost) and len(lost)<=4:
            return new
        if any(s in lost for s in ('都','也','只','还','别','没','不','前','后','早','晚','时','再','才','又')):return
        if re.search('等一?下',cue) and not a.startswith('只有'):return
        q=SequenceMatcher(a=left,b=right,autojunk=False)
        faults=[(op,j,k,p,t)for op,j,k,p,t in q.get_opcodes() if op!='equal']
        if len(faults)==1 and faults[0][0]=='replace':
            _,j,k,p,t=faults[0]
            if k-j<=3 and t-p<=4 and overlap>=4 and not HIGH.search(left[j:k]+right[p:t]):
                return new
        if a.startswith(('只有','如果')) and new.startswith(a[:2]) and len(right)>=len(left) and overlap==len(left):
            return new


def reconcile(parts):
    """Merge the final restatement only with the predicate it repeats."""
    if len(parts)==3 and CUE.fullmatch(parts[1]):
        old=parts[0];final=parts[2]
        mo=re.fullmatch(r'(.*?把)(.{2,9})(带|送|搬|拿|取|拉|推|抬)(回来|回去|来|出去|走|过来|过去)',old)
        if mo:
            prefix,thing,act,direction=mo.groups()
            if final.startswith(act) and final.endswith(direction):
                obj=final[len(act):-len(direction)]
                if 2<=len(obj)<=8 and not HIGH.search(obj+thing) and obj!=thing:
                    return prefix+obj+act+direction
            col=re.fullmatch(act+'(.色)的',final)
            if col and re.fullmatch('.色.{1,6}',thing):
                return prefix+col[1]+thing[2:]+act+direction
        common=re.fullmatch('(只)(.{1,4}?)(打包|带|买|寄|给|送|拿|准备|留)(.{1,6})',old)
        if common and final.startswith('只'+common[3]) and not HIGH.search(final[1:]):
            return common[1]+common[2]+final[1:]
        rep=re.fullmatch('(.+?)的?(?:在|由)?(.+?)的?(?:负责)?(带着|负责|介绍|办理|拿着|照看)(.{2,10})',old)
        if rep and final.endswith(rep[3]+rep[4]) and not HIGH.search(final+old) and len(final)>=len(old):return final
    if len(parts)==4 and CUE.fullmatch(parts[1]):
        patch=re.fullmatch('(.{2,6})(?:改成|换成|改为)(.{2,6})',parts[-1])
        m=re.fullmatch('(.{0,9}?)(带|陪|叫|喊|和|跟)(.{1,4})去(.{2,6})',parts[0])
        if patch and m and patch[1]==m[4] and not HIGH.search(''.join(parts[2:])):
            arg=re.fullmatch('是?'+m[2]+'(.{1,4})',parts[2])
            if arg:return m[1]+m[2]+arg[1]+'去'+patch[2]
    if len(parts)==5 and CUE.fullmatch(parts[2]) and '反' in parts[2]:
        found=[]
        for v in parts[:2]:
            m=re.fullmatch('((?:刚才|现在|今天|刚刚)?)(.{2,4})的是(.{2,3})',v)
            if not m:return
            found.append(m.groups())
        (a,x,u),(b,y,v)=found
        if x[-1]==y[-1] and u!=v and parts[3:]==[v+x[:-1],u+y[:-1]]:
            return a+v+x+'，'+b+u+y
    if len(parts)==5 and CUE.fullmatch(parts[1]):
        withdrawn=re.fullmatch('(.{2,6})不要了',parts[3])
        adj=re.fullmatch('(买|带|拿|订|要)('+NUM+')(.{1,2})',parts[2])
        if withdrawn and adj and parts[4].startswith('改') and parts[0].endswith(adj[1]+adj[3]+withdrawn[1]):
            return parts[0][:-len(withdrawn[1]+adj[3]+adj[1])]+parts[2]+re.sub('^改(?:成)?','',parts[4])


def distribute(parts):
    """Two count amendments must bind by noun, not by recency or unit alone."""
    if not 3<=len(parts)<=5:return
    if HIGH.search(''.join(parts)):return
    m=re.fullmatch('(.{0,6}?)('+NUM+')([张支套个份件只台本卷条盒杯辆袋双桌把瓶箱包])(.{1,4}?)(加|和|，)('+NUM+')([张支套个份件只台本卷条盒杯辆袋双桌把瓶箱包])(.{1,4})','，'.join(parts[:2]))
    n=2
    if not m:
        m=re.fullmatch('(.{0,6}?)('+NUM+')([张支套个份件只台本卷条盒杯辆袋双桌把瓶箱包])(.{1,4}?)(加|和)('+NUM+')([张支套个份件只台本卷条盒杯辆袋双桌把瓶箱包])(.{1,4})',parts[0])
        n=1
    if not m or m[4]==m[8] or '，' in m[1]+m[4]+m[8]:return
    fields={m[4]:m[3],m[8]:m[7]}
    edits={}
    rem='，'.join(parts[n:])
    last=0
    for q in re.finditer('(.{1,4}?)(?:也|再)?(?:要|改成|改回|改一下，|换成|换回)('+NUM+')(.)(?:，|$)',rem):
        if q.start()!=last:return
        if q[1] not in fields or q[1] in edits or fields[q[1]]!=q[3]:return
        edits[q[1]]=q[2];last=q.end()
    if len(edits)==2 and last==len(rem):
        return m[1]+edits[m[4]]+m[3]+m[4]+m[5]+edits[m[8]]+m[7]+m[8]


def decide(parts):
    for name,rule in [('quantities',distribute),('reconcile',reconcile),('topic',entity),('replace',replace_explicit),('quantity',ordered),('restart',restart)]:
        if (v:=rule(parts)):return v,name


def review(editor,text,result,*,context='',terms=(),audit=None):
    y,flags=result
    if isinstance(text,str) and y!=text and re.search('以前|从前|当初|过去|原先|以往|上周|去年',text) and re.search('[，。,](?:而|但)?(?:现在|如今|后来|这回|今年|这周)',text):
        return text,dict(revisionDeferred=1,keepChronology=1)
    if (not isinstance(text,str) or not 6<=len(text)<=118 or not isinstance(y,str)
        or context or terms or reserved(audit) or any((audit or {}).get(k) or flags.get(k) for k in RISK)
        or any(v and 'fallback' in k.lower() for k,v in flags.items())
        or not re.fullmatch('[一-鿿0-9，,。]+[。！!]?',text)
        or BLOCK.search(text) or LITERAL.search(text) or STAKE.search(text)
        or base.WARNING.search(text) or base.REPORT.search(text)):return result
    tail=text[-1:] if text[-1:] in '。！!' else ''
    parts=SEP.split(text[:-1] if tail else text)
    if not 2<=len(parts)<=8 or not all(parts):return result
    if (base.keep_utterance(text,audit) or base.cited(text)
        or re.search('商量|另外安排|备用|仍待|也算|备选|两地|两个不同|两个角色|各自|有待|再考虑|没决定|双方|分开|独立|没确定|核实|建议|申诉|反复|有条件|不一定|等结果|猜测|还要问|等消息|等确认|考虑一下',text)
        or re.search('紧急|急救|不要.{0,5}整理|确认一下|按字面|不敢确定|对方答复|证词|举个例|还没定|暂不|保密|例句|还要看|来不及核对|故意|排练|台词|重复说|照念|先不要|读两遍|算数|角色|两人各|都要记|别动|别人说|按录音|商量后|两个方案|别省|猜测|待核实',text)):
        return result
    found=decide(parts)
    if found:
        v,why=found
        if (3<=len(v)<len(text) and not META.search(v) and not (Counter(v.replace('，',''))-Counter(text))
            and not re.search('，(是|那|就|还)$|(?:给给|是是|把把|你你|我我|他他|让让)',v)):
            return v+tail,dict(explicitRevision=1,sourceProjection=1,**{'turn_'+why:1})
    if y!=text:
        # Never export a partial correction, repeated argument or crossed recipient.
        if (META.search(y) or re.search('按最早说的|刚才说的',y) and re.search('改|不对|算了',text)
            or re.search(r'(.{2,7}).{1,3}\1',y) and re.search(r'说反了|哎不是',text)
            or ('反了' in text and '，' in text and '，' not in y and len(y)>len(text)*.64)
            or ('只' in text and '只' not in y and '不对' in text)
            or (len(parts)>=4 and not FILL.fullmatch(parts[1]) and re.search('说错了|更正一下',text) and len(SEP.split(y.rstrip('。')))<2)
            or re.search('也让|不要了，改|也换成',y) and '不对' in text
            or re.search('别.{1,6}了，.{0,2}不，',text) and y.startswith('别')
            or '总共' in text and '总共' not in y and re.search('算上|包括',text)
            or '反了' in text and len(parts)>=5 and len(SEP.split(y.rstrip('。')))>=3
            or ('把' in y and re.search('拿.{1,4}的。$',y) and re.search('色.{1,5}拿.{1,4}色',y))):
            return text,dict(revisionDeferred=1,keepArguments=1)
    return result
