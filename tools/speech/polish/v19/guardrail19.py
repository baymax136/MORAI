"""Resolve only broken compounds. A full name is not permission to expand shorthand.

Operate on single-request evidence after the existing safety checks. The
source of a completion must be another unmodified clause. An intact head
noun is a strong cue for a legitimate shorter reference, especially if the
two clauses differ in topic, time or ownership. Never edit a prior turn.
"""
import re
import numpy as np
from recovery17 import changed_region
from phonetic13 import clean
import lexical19,refer19,relations19

SITE=re.compile(r'小院|雅苑|家园|别墅|山庄|庄园|居委会|小镇|小区|大院|民宿|广场|饭庄|宾馆|茶楼|公馆|公寓|花园|'
                r'旅舍|客栈|餐吧|餐厅|宿舍|大厦|楼盘|酒店|影城|影楼|码头|商圈|会所|门市|中心城|站台|公司|园区')
ADDRESS=re.compile(r'在[哪什]|什么地方|怎么(?:走|去)|到[哪什]|在哪里|地址|多远|路线|价钱|订位|房价|订房|预约|租金')
EXPLAIN=re.compile(r'未必|也有|别的|还要|那边|另一|又要|一边|反而|名称|外号|叫[做作]|门牌|隔壁那|别处|其他|两种')
DIVERGE=((r'扔|丢|废弃|扔掉|拆掉|取下|回收|不要了|退掉|删',r'留|保管|收好|收着|留下|备着|要用|存起来|放好|收起'),
         (r'已经|买过|昨天|去年|上个月|上周|去年|去过|前天',r'还没|打算|明天|明年|下个月|下周|下学期'),
         (r'没有|还没|用完|关门|停产|关了|闭馆|找不到|停课|停用',r'有[人货]|有了|照常|恢复|还有|开门|营业|重新'),
         (r'门口|露天|院外|外面|楼下',r'库里|室内|院内|里面|楼上'))
SIDE=tuple((re.compile(a),re.compile(b))for a,b in DIVERGE)
COLOR=re.compile(r'(?:[深浅冷热暖]?[黑白红黄蓝绿粉紫橙灰褐青棕银金]色|[大小中][号码]|[短长窄宽厚薄]款)$')
NAMES=re.compile(r'(?:先生|女士|同学|领导|教授|师傅|律师|总监|经理|主任|博士|老师|总裁|医生|姓|身份证|全名|学号|账号|'
                 r'地址|书名|代号|编号|项目名|题目|笔名|商标|名字|企业名|外号|绰号|原文|请保留|叫作|叫做|叫它)')
NOUN=re.compile(r'(?:设备|系统|服务|工作|产品|工具|程序|平台|机器|器材|工程|信息|功能|数据|技术|流程|业务|内容|'
                r'维护|控制|检测|安装|调试|计划|表格|报告|课程|记录|记录表|通知|方案|凭证|登记|细则|规范|手续|'
                r'报告书|协议|申请|安排|资料|管理|调度|电源|目录|文件|操作|时间|格式|图纸|培训|练习|清单|分析|设计)$')
NEUTRAL=re.compile(r'各|另|不同|一个是|但是|只[有要用]|以为|区别|试着|对面那|混淆|并列|对照|哪种|比较|过[去来]叫|相对|'
                   r'发给|送给|寄往|寄给|拨打|报价|售价|买卖|下单|是[他她您]的|换了|称为|命名|品牌|名单|发票|授权')
DELICATE=re.compile(r'[零〇一二两三四五六七八九十百千万亿\d]|未|无|不|别|没|莫|非|勿|得|最|必须|我|你|他|她|谁|哪|任|'
                    r'钱|元|只|应当|禁止|接受|拒绝|证件|保密|银行|剂量|药物|毒|过敏|权限|更改|改口|结算|姓名|地名')
PAUSE=relations19.PAUSE


def opposed(a,b):
    def neutral(s):
        return re.sub(r'有没[有]?|能不能|是不是|好不好|会不会|可不可以','',s)
    a,b=neutral(a),neutral(b)
    return any(p.search(a) and q.search(b) or p.search(b) and q.search(a)for p,q in SIDE)


def prefix_evidence(index,s,i):
    return max([0]+[index.words.get(s[j:i],0)for j in range(max(0,i-5),i-1)])


def suffix_evidence(index,s,i):
    return max([0]+[index.words.get(s[i:j],0)for j in range(i+2,min(len(s),i+5)+1)])


def joined(index,s,i):
    return max([0]+[index.words.get(s[l:h],0)for l in range(max(0,i-4),i)
                    for h in range(i+1,min(len(s),l+5)+1)])


def local_score(editor,s,offset,word):
    """Four independent masks with both the other clause and the donor absent."""
    if not 0<offset<len(s) or len(s)+len(word)>84:
        return
    model=editor.semantic.load()
    samples=[]
    for term in ('',word):
        row=model.encode(s[:offset]+term+s[offset:])
        for p in (offset,offset+len(term)+1):
            pick=row[p]
            if pick<5:
                return
            masked=row.copy()
            masked[p]=4
            samples.append((masked,p-1,pick))
    scores=model.predict([x for x,_,_ in samples])
    values=[]
    for k,(_,p,q)in enumerate(samples):
        logit=scores[k,p].astype(np.float64)
        values.append(float(logit[q]-np.logaddexp.reduce(logit)))
    return values


def links(text,prior,i,stop,word):
    parts=[clean(z)for z in PAUSE.split(text)]
    n=0
    for p,s in enumerate(parts):
        if n<=i and stop<=n+len(s) and s:
            break
        n+=len(s)
    else:
        return
    at=i-n
    after=stop-n
    found=[]
    sources=[clean(z) for z in PAUSE.split(prior[-384:])]+parts[:p]
    earlier=len(sources)
    for j,other in enumerate(sources+parts[p+1:]):
        for mat in re.finditer(re.escape(word),other):
            left=right=0
            while left<min(10,at,mat.start()) and s[at-left-1]==other[mat.start()-left-1]:
                left+=1
            while (right<min(10,len(s)-after,len(other)-mat.end()) and
                   s[after+right]==other[mat.end()+right]):
                right+=1
            if left+right>=2:
                found.append((left+right,left,right,other,j<earlier))
    if found:
        _,l,r,donor,forward=max(found)
        return s,donor,at,l,r,forward


def shorthand(editor,text,prior,value,trace):
    x,y=clean(text),clean(value)
    if x==y or len(text)>480 or not x:
        return False
    i,j,k=changed_region(x,y)
    if not (0<=i<=j<=len(x) and i<k<=len(y) and k-i<=8 and (i==j or j-i==k-i)):
        return False
    word=y[i:k]
    if i!=j:
        # Ordinary nouns can be names. In directions, ask for confirmation
        # when a homophone lies in the name of a venue.
        if (SITE.search(x[i:min(len(x),i+7)]) and ADDRESS.search(text) and
                not lexical19.frequency(editor,x,i) and not lexical19.frequency(editor,y,i)):
            return True
    pair=links(text,prior,i,j,word)
    if not pair:
        return False
    old,donor,at,left,right,forward=pair
    if i!=j:
        if opposed(old,donor):
            return True
        return bool(EXPLAIN.search(old+donor) and
                    re.search(r'我[的家]|她[的家]|他[的家]|两个|另一|其他',old+donor) and
                    not (lexical19.frequency(editor,x,i)==0 and lexical19.frequency(editor,y,i)>=8))
    if left==0 or right==0 or len(word)<2:
        return False
    long=old[:at]+word+old[at:]
    a=prefix_evidence(editor.index,old,at)
    b=suffix_evidence(editor.index,old,at)
    l=joined(editor.index,long,at)
    r=joined(editor.index,long,at+len(word))
    if (opposed(old,donor) or COLOR.search(old[:at])) and min(left,right)>=2 and b>=5 and l<=a and r<=b:
        return True
    # A whole unit on the right can extend beyond the donor's last glyph.
    if right==1 and left>=2 and a>=6 and b>=6 and l<5 and r<5:
        return True
    if not forward or min(left,right)<2 or b<7 or l>=7 or r>b or len(word)>4:
        return False
    if len(word)>2 and b<10:
        return False
    vals=local_score(editor,old,at,word)
    if not vals:
        return True
    old_left,old_right,new_left,new_right=vals
    gain=new_left+new_right-old_left-old_right
    if len(word)==2:
        return not (old_right<-2. and (gain>3.0 or old_right<-8. and new_right>old_right+2.))
    return bool(old_right>-.70 and gain<2.)


def safe_source(text):
    return (8<=len(text)<=94 and not NEUTRAL.search(text) and not NAMES.search(re.sub(r'^(?:师傅|老师|先生|女士)(?=[到去说请刚要帮给])','',text)) and
            not lexical19.DANGER.search(text) and not relations19.distinction(text) and refer19.possible(text))


def allow_lexeme(editor,text,value,trace):
    """A negative or completed event may describe the same technical item.

    This exception is confined to a malformed interior character. It never
    upgrades a shorter reference or changes the subject, number or negation.
    """
    if not trace.get('referenceSpelling') or trace.get('referenceConfidence',0)<.999 or not safe_source(text):
        return False
    x,y=clean(text),clean(value)
    i,j,k=changed_region(x,y)
    if not (len(x)==len(y) and j==k==i+1 and i>0 and 0<k<len(y)):
        return False
    if DELICATE.search(x[i]+y[i]) or lexical19.frequency(editor,x,i) or lexical19.frequency(editor,y,i)<8:
        return False
    pair=links(text,'',i,j,y[i])
    if not pair:
        return False
    old,other,at,left,right,_=pair
    phrase=old[at-left:at]+y[i]+old[at+1:at+1+right]
    return (min(left,right)>=2 and left+right>=5 and NOUN.search(phrase) and not opposed(old,other)
            and not relations19.OPPOSITION.search(text) and not relations19.LABEL.search(text))


def complete(editor,text,prior,original):
    """Second chance only at a sharply localized, independently broken word."""
    value,trace=original
    if (prior or value!=text or not safe_source(text) or any(trace.get(k)for k in (
        'keepTerm','keepRecord','keepSpoken','keepScope','keepPriorScope','keepContrast',
        'keepProperName','keepIdentity','keepRevisionPause','keepRelation','keepLexical')) or
        any(v for k,v in trace.items() if 'fallback' in k.lower())):
        return original
    import polish19
    if polish19.multiple(text,'') or polish19.LITERAL.search(text):
        return original
    options=refer19.proposals(text,editor.score('context',text),editor.index)
    if not options:
        return original
    first=options[0]
    a,b=first.donor
    i,j=first.recipient
    u,v=first.removed
    donor,short,part=text[a:b],text[i:j],text[u:v]
    target=text[:i]+donor+text[j:]
    if (first.confidence<.999 or first.boundary<-.075 or min(len(short),len(donor))<4 or
           text.count(donor)!=1 or text.count(short)!=1 or target.count(donor)!=2 or
           NEUTRAL.search(donor) or DELICATE.search(part) or refer19.sensitive(text,first,editor.index) or
           any(t.score>first.score-1.8 and text[:t.recipient[0]]+text[slice(*t.donor)]+text[t.recipient[1]:]!=target
               for t in options[1:]) or not polish19.permit_identity(text,target) or
           polish19.competing(text,target,prior) or editor.keep_entity(text,target) or
           relations19.veto(text,target) or first.mode not in (1,2)):
        return original
    at=u-a
    index=editor.index
    info=dict(referenceConfidence=round(first.confidence,5),referenceBoundary=round(first.boundary,3),
              referenceSpelling=int(first.mode==2),referenceCopy=int(first.mode==1),fracture=1)
    if first.mode==1:
        if (not 2<=len(part)<=8 or min(at,b-v)<2 or refer19.AGAINST.search(text) or
                refer19.BAD_FIRST.intersection(short[:1]) or refer19.BAD_LAST.intersection(short[-1:]) or
                not refer19.fractured(text,first,index) or re.search('还有|另|那边|两份|一起|分别|叫|计价|称呼|有的',text)):
            return original
        pair=links(text,prior,len(clean(text[:i+at])),len(clean(text[:i+at])),part)
        if not pair or opposed(*pair[:2]):
            return original
        vals=local_score(editor,pair[0],pair[2],part)
        if not vals or min(vals[:2])>-5. or sum(vals[2:])-sum(vals[:2])<4.8 or min(vals[2:])<-6.:
            return original
        info.update(textCharacters=len(part),textRestored=1,textMulti=1)
    else:
        # A broad "contact" guard in the old editor also covered the job
        # function of a person. Permit only a genuine common noun error.
        if (not NOUN.search(donor) or len(donor)<5 or DELICATE.search(short[at]) or
                index.distance(part,short[at])!=0 or lexical19.frequency(editor,short,at)>0 or
                lexical19.frequency(editor,donor,at)<8 or
                refer19.spelling(text,first,index,editor.semantic,0)!=first):
            return original
    if shorthand(editor,text,prior,target,info):
        return original
    return target,info


def read_pair(editor,text,positions,sources,alternatives):
    """Margin between two readings with *both* mentions hidden."""
    model=editor.semantic.load()
    ids=model.encode(text)
    if len(ids)<len(text)+1:return
    choices=[]
    for pos,a,b in zip(positions,sources,alternatives,strict=True):
        x,y=model.encode(a)[1],model.encode(b)[1]
        if min(x,y)<5 or x==y or ids[1+pos]not in (x,y):return
        ids[1+pos]=4
        choices.append((pos,x,y))
    out=model.predict([ids])[0]
    ratios=np.asarray([out[p,x]-out[p,y]for p,x,y in choices],dtype=float)
    if np.isfinite(ratios).all():return ratios


def noun_agreement(editor,text,k,value,trace):
    """Do not copy a homophone *against* a specific counting expression.

    To reverse a reading require a confident, independently computed
    copy direction and a positive mask test for the noun in both clauses.
    """
    import grammar19
    src,dst=text[k],value[k]
    if src==dst or DELICATE.search(src+dst) or editor.index.distance(src,dst)!=0:return
    if not any((dst in g)!=(src in g) for g in grammar19.HEADS.values()):return
    if not re.search(grammar19.QUANTITY+'['+''.join(grammar19.HEADS)+']',text):return
    matches=refer19.proposals(text,editor.score('context',text),editor.index)
    if not matches:return
    top=matches[0]
    if top.mode!=2 or top.confidence<.995:return
    a,b=top.donor
    i,j=top.recipient
    if top.removed!=(b-1,b) or b-a<3 or k not in (b-1,j-1):return
    if text[a:b-1]!=text[i:j-1] or text[a:b-1]in ('一个','这个','那个'):return
    votes=[grammar19.classify(text,l,h,src,dst)for l,h in ((a,b),(i,j))]
    if -1 not in votes:return
    abstain=text,dict(keepClassifier=1)
    if 1 in votes or k!=b-1 or top.boundary<-.62 or not refer19.eligible(text,top,editor.index):return abstain
    if not refer19.EDGE.search(text[min(b,j):max(a,i)]):return abstain
    if re.search('分别|两个|两样|另一|一起|各|一边|一类|各自|单独|然后再|同时|那家|不一样|一对|还有|以外|除此|多余',text):return abstain
    margins=read_pair(editor,text,[b-1,j-1],src*2,dst*2)
    if margins is None or min(margins)<.15 or max(margins)<1.35:return abstain
    y=text[:j-1]+src+text[j:]
    if y.count(text[a:b])!=2 or text.count(text[i:j])!=1 or relations19.veto(text,y):return abstain
    return y,dict(referenceSpelling=1,referenceConfidence=round(top.confidence,5),
                  referenceBoundary=round(top.boundary,3),classifierSupport=1)


def tandem(editor,text,k,value,trace):
    """Complete the other half of an attested two-glyph homophone.

    Start at a spelling already approved in the original pipeline. A
    repeated long left anchor and a unique established word are required.
    Never cross a name, an argument delimiter or a clause boundary.
    """
    if not trace.get('semanticEdits') or k<3 or k+1>=len(text):return
    prefix=text[k-3:k]
    before=text[k:k+2]
    current=value[k:k+2]
    if not re.fullmatch('[一-鿿]{5}',prefix+before) or text.count(prefix)!=2:return
    if any(g in refer19.COMMON for g in prefix) or DELICATE.search(before+current) or SITE.search(text):return
    if editor.index.words.get(before,0)>=4:return
    l=text.find(prefix)+3
    if l+2>=k-3 or not refer19.EDGE.search(text[l+2:k-3]):return
    full=text[l:l+2]
    if (full[0]!=current[0] or full[1]==current[1] or not re.fullmatch('[一-鿿]{2}',full) or
            DELICATE.search(full) or editor.index.words.get(full,0)<7):return
    if editor.index.words.get(current,0)>=editor.index.words.get(full,0):return
    if any(editor.index.distance(s,t)!=0 for s,t in zip(before,full)):return
    if any(lexical19.frequency(editor,text,j)>=5 for j in (k,k+1)):return
    if re.search('原来|签字|对比|名字|名叫|来历|分别|同一个|写作|两个|一回事|字面|名称|其中|还有|两个版本|实在|当成|到底|大概|各有',text):return
    score1=read_pair(editor,text,[l,k],full[0]*2,before[0]*2)
    score2=read_pair(editor,text,[l+1,k+1],full[1]*2,before[1]*2)
    if (score1 is None or score2 is None or min(score1)<.72 or max(score1)<3.
            or min(score2)<-.2 or max(score2)<1.1 or sum(score2)<1.):return
    y=text[:k]+full+text[k+2:]
    if (y.count(prefix+full)!=2 or relations19.veto(text,y) or
            lexical19.stable_reading(editor,text,'',y,trace)):return
    return y,dict(trace,semanticEdits=2,pairedHomophone=1)


def agreement(editor,text,value,trace):
    if (len(text)!=len(value) or not 10<=len(text)<=94 or text==value or not safe_source(text)):return
    k,j,v=changed_region(text,value)
    if j!=v or j!=k+1:return
    import polish19
    if (polish19.multiple(text,'') or polish19.LITERAL.search(text) or
            any(trace.get(a)for a in ('keepTerm','keepIdentity','keepRecord','keepProperName','keepRelation'))):return
    return noun_agreement(editor,text,k,value,trace) or tandem(editor,text,k,value,trace)


def check(editor,text,prior,value,trace):
    # In an already punctuated draft, adding a comma inside an ordinal
    # or an uninterrupted noun can change meaning even when CER is zero.
    # The optional formatting preview remains available for re-punctuation.
    if (text!=value and text.rstrip().endswith(('。','？','！','?','!')) and
            text.replace('，','')==value.replace('，','') and
            (len(text)<=96 or re.search(r'倒数|第[一二三四五六七八九十]|[不没未别]|(?:\d|[一-鿿])[,，][\d%]',value))):
        return text,dict(keepPunctuation=1)
    if not prior and (z:=agreement(editor,text,value,trace)):return z
    if shorthand(editor,text,prior,value,trace):
        return text,dict(keepShort=1)
    if value==text:
        return complete(editor,text,prior,(value,trace))
    return value,trace
