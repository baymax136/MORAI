"""Risk controls for *unvoiced* edits in faithful mode.

An expansion that sounds natural in isolation is weak evidence. Prefer a
reference in a second clause. Test ungrounded proposals against a separately
masked spelling and the plausibility of both of the original neighbours.
"""
import re
import numpy as np

from phonetic13 import clean
from recovery17 import changed_region

FILLER=re.compile('那个|这个|这样子|然后|就是说|我觉得|比如说|啊|哦|嗯|呃|嘛|呀|唉|诶|哎|痾')
DANGER=re.compile(r'药[物品量片方]|剂量|医嘱|服用|过敏|收款|支付|账号|卡号|发票|金额|款项|转账|密码|按原|用户名|'
                  r'撤回|取消|拒绝|同意|批准|改成|口误|说错|搞错|你说|我说|他[说叫]|她[说叫]|'
                  r'人名|路名|街道|省道|国道|路段|地名|店名|机构名|姓|身份证|合同号|命令|[0-9@#%/《》“”「」]')
ASSERTION=re.compile('只能|需要|务必|必须|应该|请勿|可以|允许|不得|没有|不能|已经|确认|可能|不要|我方|同意|'
                     '他|她|它|你|我|不|未|没|别|否|无|钱|元|块钱|[零一二三四五六七八九十百千万两亿〇]')
OPPOSED=set('买卖前后左右借贷进退开关上下是否无不没有未都只去来给找他她它我你谁更再还又')
NAME_HINT=re.compile(r'(?:到|去|在|经过|离|从|距|往|沿着?|驶向|住|位于|附近|迎面|靠近|抵达|南边|西边|路口)[一-鿿]{0,5}$')
ACTION=re.compile(r'上传到|下载到|复制到|安装到|移动到|拖到|选择到|添加到|存放到|迁移到|放到|保存到')
VULNERABLE=re.compile('药[物品量片方]|剂量|医嘱|服用|过敏|收款|支付|账号|卡号|金额|款项|转账|密码|按原|用户名|毒|'
                      '人名|路名|街道|省道|国道|路段|地名|店名|机构名|姓|身份证|合同号|命令|[0-9@#%/《》“”「」]')


def frequency(editor,x,i):
    return max([0]+[editor.index.words.get(x[p:q],0)
                     for p in range(max(i-3,0),i+1)
                     for q in range(max(p+2,i+1),min(len(x),p+4)+1)])


def located(x,y,i,places):
    """A changed suffix can itself be the error. Keep adjacent address hints."""
    if places.search(x[max(0,i-2):i]) or places.search(x[i+1:i+6]):
        return True
    if places.match(x[i:]):
        return (NAME_HINT.search(ACTION.sub('',x[:i])) or re.match('站|口|线|区|路|村|方向|附近|门口',x[i+1:])
                or bool(places.match(y[i:])))
    return False


def attested(x,y,i,stop,context):
    # A matching word must lie wholly outside the proposed change, including
    # its neighbouring characters. Do not accept an overlap with itself.
    other=(clean(context),x[:i],x[stop:])
    for p in range(max(0,i-3),i+1):
        for q in range(max(p+2,stop),min(len(y),stop+3)+1):
            if any(y[p:q] in part for part in other):
                return True
    return False


def spelling(editor,x,y,context,place=False):
    if len(y)!=len(x):
        return False
    indices=[i for i,(a,b) in enumerate(zip(x,y)) if a!=b]
    if any(x[i] in OPPOSED and y[i] in OPPOSED for i in indices):
        return False
    changed=[i for i in indices if not attested(x,y,i,i+1,context)]
    if not changed:
        return True
    smooth=''.join(v for i,v in enumerate(x) if i not in indices)
    if (len(x)>94 or len(changed)>4 or VULNERABLE.search(x) or
            (FILLER.search(smooth) and (len(x)>24 or len(FILLER.findall(smooth))>=2 or
                                       re.search('[零一二三四五六七八九十百千万〇]{3,}',smooth))) or
            any(x[i] in '的得地' or y[i] in '的得地' for i in changed)):
        return False
    model=editor.semantic.load()
    masks=[]
    before=model.encode(x)
    after=model.encode(y)
    for i in changed:
        if min(before[i+1],after[i+1])<5:
            return False
        row=before.copy()
        row[i+1]=4
        masks.append(row)
    scores=model.predict(masks)
    difference=[float(row[i,after[i+1]]-row[i,before[i+1]]) for i,row in zip(changed,scores)]
    prior=float(model.evidence(x,y))
    # Mask a token again after the other proposed changes. Adjacent errors
    # should form one well-supported word, even when the original masks had
    # too little context. Never extend this exception to separate phrases.
    joint=False
    if (len(changed)>1 and max(changed)-min(changed)<=4 and prior>=.98 and
            max(difference)>=8 and min(difference)>-2 and
            all(frequency(editor,y,i)>=6 for i in changed)):
        corrected=[]
        for i in changed:
            row=after.copy()
            row[i+1]=4
            corrected.append(row)
        scores=model.predict(corrected)
        confidence=[float(row[i,after[i+1]]-row[i,before[i+1]]) for i,row in zip(changed,scores)]
        joint=min(confidence)>2. and np.mean(confidence)>8.
    for i,gain in zip(changed,difference):
        known=frequency(editor,x,i)
        candidate=frequency(editor,y,i)
        if (x[i] in OPPOSED or y[i] in OPPOSED) and gain<14. and (gain<8 or prior<.96):
            return False
        if min(known,candidate)==0 and max(known,candidate)<4 and prior<.7 and gain<13:
            return False
        if (not known and not candidate and gain<14. and prior<.98 and len(changed)==1
                and i<len(x)-1 and re.match('[一二三四五六七八九十两0-9][份件张套组个]',x[i+1:])):
            return False
        if joint and candidate>=known+2 and not place:
            continue
        if known>=5 and candidate>=5:
            if prior<.84 or gain<7.5 or known>candidate+2:
                # Established variant in an explicit UI or software context.
                if not (prior>.55 and gain>4 and re.search('软件|登录|网页|页面|浏览器|链接|系统|程序',x)):
                    return False
                continue
            if gain<8.5 and prior<.98:
                return False
        if place and (gain<7 or prior<.77 or known>=5 and candidate<=known):
            return False
        if i>0 and x[i-1]==x[i] and known>=3:
            return False
        if i+1<len(x) and x[i+1]==x[i] and known>=3:
            return False
        if gain<3.5 or (gain<7 and not (candidate>=4 and prior>.94)):
            # Multiple neighbouring corruptions lower the blind margin for
            # each individual token. Require strong overall support.
            if len(changed)==1 or prior<.95 or np.mean(difference)<8:
                return False
        if prior<.7 and gain<11:
            return False
    return True


def gap(editor,text,x,y,trace,context):
    i,j,k=changed_region(x,y)
    if i!=j or i==0 or i==len(x) or k-i>8 or DANGER.search(text):
        return False
    word=y[i:k]
    if ASSERTION.search(word):
        return False
    # Older cross-clause copy can be triggered by repeated functional
    # phrases, measurements and restarts. Require a content-bearing anchor.
    if trace.get('contextCopy'):
        anchors=x[max(0,i-2):i]+x[i:i+2]
        if (FILLER.search(text) or re.search('[一二三四五六七八九十两百千零]',anchors) or
                re.search(r'(.)\1',word)):
            return False
        if len(text)>45 or re.search('[一二三四五六七八九十两百千万零]{2,}|多种|多家|多数|分别|同样|有些|一[些类部分]',x):
            return False
        # A long compound can collapse to its initial and terminal glyphs.
        # Allow those two anchors only across different clauses, with a
        # unique full donor and no supported short reading in this turn.
        short=x[i-1:i+1]
        full=y[i-1:k+1]
        if (len(word)>=4 and len(set(short))==2 and x.count(full)==1 and x.count(short)==1+full.count(short)
                and not re.search('[了的个这那和是都就着又被上中下后里要到做再呢啊呀人们也说把谁能]',short)
                and re.search('[。；，、！？,;!?]',text) and not editor.index.words.get(short)):
            for clause in re.split('[。；，、！？,;!?]',text):
                if full in clean(clause) and short not in clean(clause).replace(full,''):
                    return True
        return any(y[i-a:k+b] in part for a,b in ((2,1),(1,2)) if i>=a and len(x)-i>=b
                   for part in (x[:i],x[i:],clean(context)))
    if (len(y)>27 or k-i>4 or FILLER.search(text) or re.search('什么的|这么|这么个|这个|那个|我就|就是说|比较',text) or
            re.search('[零一二三四五六七八九十百千万亿〇]{2,}',x[max(0,i-3):i+2])):
        return False
    if re.search('[一二三四五六七八九十两百千零][个名处张家款台间]$',x[:i]):
        return False
    if k-i>=2 and word in x:
        return False
    model=editor.semantic.load()
    ids,proposal=model.encode(x),model.encode(y)
    if min(proposal[i+1:k+1])<5:
        return False
    rows=[]
    for seq,right in ((ids,i),(proposal,k)):
        for p in (i,right+1):
            masked=seq.copy()
            masked[p]=4
            rows.append((masked,p,seq[p]))
    for p in range(i+1,k+1):
        masked=proposal.copy()
        masked[p]=4
        rows.append((masked,p,proposal[p]))
    scores=model.predict([r[0] for r in rows])
    evidence=[]
    for d,(_,p,code) in zip(scores,rows):
        logp=d[p-1]
        evidence.append(float(logp[code]-np.logaddexp.reduce(logp.astype(np.float64))))
    first=scores[4,i]
    margin=first[proposal[i+1]]-first[ids[i+1]]
    if (margin<14 and not (k-i==1 and margin>=12 and min(evidence[:2])<-13.)) or min(evidence[4:])<-4.:
        return False
    support=sum(evidence[2:4])-sum(evidence[:2])
    if support<5 or min(evidence[:2])>-3.5:
        return False
    return model.evidence(x,y)>.955


def allow(editor,text,x,y,stats,context,place=False):
    # Faithful dictation never deletes spoken restarts or fills and deletes
    # in the same operation. Cleanup is a separate explicit preview.
    if len(y)<len(x) or stats.get('dropped'):
        return False
    if len(y)>len(x):
        return gap(editor,text,x,y,stats,context)
    return spelling(editor,x,y,context,place)


# A full description in the next clause may be one subtype of a
# broader topic. It is not necessarily the expansion of an abbreviation.
UNIT_END=re.compile(r'(?:第?[零〇一二两三四五六七八九十百千万几半多\d]+|这|那|某)(?:个|位|名|人|台|辆|套|件|匹|头|只|间|本|张|条|家|次|组|部|笔|双|份|块|棵|天|杯|把|封|盒|碗|车|包|项|瓶|排|支|门|面|站|节|公里|米|层|种|场|座|幢|架|套|箱|斤|幅|批|班|队|盘|对|种|串|款|道|台)$')
ROLES=re.compile(r'(?P<group>男|女|老|新|大|小|高|低|前|后|内|外|上|下|甲|乙|东|西|南|北)(?P<role>生|方|人|组|队|手|排|校|区|部|校区|部门|场|年级|老师|同学|队员|成员|员工|学生|会员|客户|嘉宾|朋友|孩子|工人|司机|客人|演员|运动员)$')
SCOPE_LIST=re.compile(
    r'(?:主要|首先|有的|其次|大多|一般|现在|通常|常见|很多|其中|尤其|比如|例如|包括|包含|一类|有一种|有一部分)'
    r'.{0,4}(?:以|靠|用|在|是|为|指|有|叫|分)|举例|为主|为例|诸如|比如说|包括|例如|包含|分别是')
COORDINATES=re.compile(r'[左右前后上下东西南北](?:手|脚|眼|肩|腿|耳|臂|膝|侧|半|方|门|边|部|岸|翼|角|端|排|区|座|站|线|路|段|楼|山|街|队|班|层|厅)')
SCAN_REPEAT=re.compile(r'([一-鿿])\1|([一-鿿]{2,4}).{0,2}\2')
REFORMULATE=re.compile(r'^(?:对|也?就是(?:说)?|我是说|啊|呃|再|要|得|还是|那个|这次|嗯|应该|所以)')


def stable_reading(editor,text,prior,value,stats):
    """Keep supported source words unless another independent mention breaks the tie."""
    x,y=clean(text),clean(value)
    if x==y or not x or len(x)>480:
        return False
    i,j,k=changed_region(x,y)
    if not 0<=i<=j<=len(x) or k<i:
        return False
    if i==j<k:
        word=y[i:k]
        left=x[:i]
        right=x[i:]
        if len(word)>=2 and any(left.endswith(word[-p:]) and REFORMULATE.match(word[:-p])
                                for p in range(1,min(len(word),6))):
            return True
        # A restarted predicate next to an abandoned syllable cannot be
        # established by copying its own earlier repetition.
        if len(word)>=2 and SCAN_REPEAT.search(text) and (
                word.endswith(left[-2:]) and len(left)>=2 or
                word.startswith(right[:2]) and len(right)>=2):
            return True
        if not attested(x,y,i,k,prior) and UNIT_END.search(left):
            return True
        role=ROLES.search(left)
        if (role and ROLES.fullmatch(word) and word.endswith(role['role']) and
                role['group']!=word[0]):
            return True
        if stats.get('referenceCopy') or stats.get('contextCopy'):
            if (not prior and i>0 and i<len(x) and SCOPE_LIST.search(text)
                    and re.search(r'[，,、:：]',text) and not re.search('[。！?？；;].+',text)):
                return True
            return False
        if (stats.get('strongGap') and not prior and not attested(x,y,i,k,prior) and
                len(word)>=2 and i>0 and i<len(x) and frequency(editor,x,i-1)>=5 and
                frequency(editor,x,i)>=5):
            return True
        return False
    if (len(x)!=len(y) or j!=i+1 or k!=i+1 or stats.get('referenceSpelling') or
            stats.get('contextSpelling') or attested(x,y,i,i+1,prior)):
        return False
    if COORDINATES.match(x[i:]) and not COORDINATES.match(y[i:]):
        return True
    old=frequency(editor,x,i)
    new=frequency(editor,y,i)
    if old>=5 and new>=5:
        # If the old word is valid and at least as common, do not change
        # a standalone homophone on popularity alone. An unanchored
        # subject at the start of the turn is particularly ambiguous.
        if old>=new or i==0 and old+3>=new:
            return True
        if re.search('称为|解释为|意思是|说的[是就]|叫作|这里指|怎么写',text):
            return True
    return False


