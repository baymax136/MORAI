"""Second opinion for narrowly grounded homophones. Never edit a committed prefix."""
from __future__ import annotations
import re
import numpy as np
from phonetic13 import clean
import lexical19
import textguard19
import semantic15
import literalspan19
import respect19
import relations19


QUOTE=re.compile(r'引号|原文|原话|照[录抄读写]|照着|完整保留|一个字也|一字不[改差]|别替|不要改|保留|字面|逐字|怎么[写读]|原样|拼音|谐音|发音|读音|错字|错别字|同音|写成|写的|印的|上写|上印|字样|字幕上|偏偏|实际上叫|区别|并非|不是.{0,15}[而但]|叫|写作|牌子|名字|姓名|人名|别名|姓[氏名]|昵称|绰号|地名|收件|代号|编号|密码|账号|转账|金额|剂量|医嘱|药量|身份证|[“”‘’「」《》<>@#=/\\\x60"]')
ENTITY=re.compile('女士|先生|医生|经理|主任|同学|联系人|教授|教练|警官|同事|导演|记者|律师|工号|门牌|地铁站|大街|地址|商标|品牌|小区|快递单|登机牌')
STOP=set('是未勿莫别得的地了着我他她它你您这那没无不否别非要应需再只就会可在和也都啊嗯呃呢嘛还吗么啦嘛或能必以一二三四五六七八九十百千万亿元年月日号点分次个两零上下')
HAN=re.compile('[一-鿿]')
HOLD=('keepTerm','keepRecord','keepSpoken','keepProperName','keepScope','keepPriorScope','keepLabel',
      'keepIdentity','keepContrast','keepCritical','verbatim','keepRelation','keepRevisionPause',
      'keepCompeting','keepHistory','keepDistinct','keepFact','keepNumber','keepExact')

def blocked(text,prior,terms):
    both=prior[-160:]+text
    return (not 6<=len(text)<=90 or len(prior)>384 or bool(terms)
            or QUOTE.search(both) or lexical19.VULNERABLE.search(both) or ENTITY.search(both) or textguard19.NO_EDIT.search(both)
            or textguard19.DISCONNECT.search(both) or respect19.EXACT.search(both)
            or re.search(r'\d[./小万千百元块号]|[a-zA-Z]{2,}|(?:不对|说错了|说反了|我是说|改成|换个话题|下一位)',both))

def probe(editor,text,prior=''):
    """Score the seen reading, its masked reconstruction and the reverse replacement.
    Only propose character substitutions. Source punctuation stays byte-for-byte intact.
    """
    body=clean(text)
    if not 6<=len(body)<=86 or not re.fullmatch('[一-鿿]+',body):return []
    prefix=prior[-(94-len(text)):] if len(text)<94 else ''
    seq=prefix+text
    offset=len(prefix)
    places=[m.start() for m in HAN.finditer(text)]
    if len(places)!=len(body) or ''.join(text[j] for j in places)!=body:return []
    model=editor.semantic.load()
    ids=[2]+[model.vocab.get(c,1) for c in seq]+[3]
    matrix=model.predict([ids])[0]
    choices=[]
    for j,c in enumerate(body):
        i=places[j]+offset
        a=ids[i+1]
        if a<5 or c in STOP:continue
        row=matrix[i]
        b=int(np.argmax(row))
        if a==b or b<5:continue
        word=model.inv.get(b,'')
        if len(word)!=1 or not HAN.fullmatch(word) or word in STOP:continue
        distance=float(editor.index.distance(c,word))
        if distance>1.:continue
        x=places[j]
        delta=float(row[b]-row[a])
        target=body[:j]+word+body[j+1:]
        anchor=lexical19.attested(body,target,j,j+1,clean(prefix))
        if delta<.3 and not anchor:continue
        old=lexical19.frequency(editor,body,j)
        new=lexical19.frequency(editor,target,j)
        choices.append((i,j,x,a,b,word,delta,old,new,distance,anchor))
    if not 1<=len(choices)<=3:return []
    batch=[]
    for i,j,x,a,b,word,*_ in choices:
        hidden=ids.copy();hidden[i+1]=4
        fixed=ids.copy();fixed[i+1]=b
        batch.extend([hidden,fixed])
    masks=model.predict(batch)
    out=[]
    for z,(i,j,x,a,b,word,delta,old,new,distance,anchor) in enumerate(choices):
        masked=masks[z*2,i].astype('float64')
        fixed=masks[z*2+1,i].astype('float64')
        conf=float(masked[b]-np.logaddexp.reduce(masked))
        alt=body[:j]+word+body[j+1:]
        known=any(body[p:q] in prefix+body[:p] or body[p:q] in body[q:]
                  for p in range(max(0,j-1),j+1) for q in (p+2,) if q<=len(body))
        item=dict(pos=x,word=word,delta=delta,old=float(old),new=float(new),distance=distance,
                  echo=bool(anchor),known=bool(known),mask=float(masked[b]-masked[a]),
                  conf=conf,stable=float(fixed[b]-fixed[a]),named=bool(textguard19.named(text,x)),
                  protected=not semantic15.admissible(body,alt))
        out.append(item)
    return out

INSCRIPTION=re.compile(r'(?:印着|印的|上印|叫做|叫作|写作|写的是|写成|读作|拼成|原字|原话|照录|原样|刻着|署名|别号|标题叫|牌子上|这[两三四几]个字|谐音|两种写法|字面|绰号|同名|[“”‘’「」《》])')
CAUTION=re.compile('姓|同名|别名|地址|落款|对照|文中|原来叫|有两|另外|区分|对比|两家|称呼|单独|分别|故意|并列|各自|前者|后者|简称|正式名称|一直叫|单子上|人家叫|一个叫|乡镇|车站|公司|门店|品牌|路口|学校|工厂|路名|店名|街名|凭证|收据上|那个字|叫|读成|字是|两个词|姓氏|绰号|不是.{0,9}是')
ADDRESS=re.compile('街|巷|市|省|县|号|镇|座|村|区|路口|路边|站|桥|园|大道|胡同|小区|机场|酒店|小镇|公司|大厦|小组|老家')
SPECIAL=set('性别金额签字年月号钱人名剂量点元不行否借贷买卖到期日取消转账')


def near_name(x,p):
    return (textguard19.named(x,p) or re.search(r'(?:[老小阿]|名字是|同事|介绍一下|认识|通知|称呼|姓|先生|小姐|师傅叫|发给|署名为|联系人是).?$',x[:p])
            or ADDRESS.match(x[p+1:]) or textguard19.TITLE.match(x[p+1:]))


def recurring(editor,text,context):
    """Recover an entire heard compound, not only its most obvious wrong character.
    Search in earlier clauses only. Each proposed letter must also be
    supported by a local mask with neither the old nor the new character visible.
    """
    seq=context[-80:]+'。'+text
    cut=len(seq)-len(text)
    readings={}
    for j in range(len(seq)-1):
        if not HAN.fullmatch(seq[j]) or not HAN.fullmatch(seq[j+1]):continue
        a,b=seq[j:j+2]
        key=editor.index.read(a+b)
        if key:readings.setdefault(key,[]).append(j)
    if sum(len(v)**2 for v in readings.values())>360:return
    possible={}
    for members in readings.values():
        for j in members:
            i=j-cut
            if i<0:continue
            body=text[i:i+2]
            for k in members:
                if k>=j-2 or not re.search('[。；，,？！!?]',seq[k+2:j]):continue
                donor=seq[k:k+2]
                if donor==body or any(editor.index.distance(x,y) for x,y in zip(donor,body)):continue
                # Extend matched phonetic context, including a second homophone.
                width=2
                while width<5 and j+width<len(seq) and k+width<j and HAN.fullmatch(seq[k+width]) and HAN.fullmatch(seq[j+width]) and not editor.index.distance(seq[k+width],seq[j+width]):
                    width+=1
                after=seq[k:k+width];before=text[i:i+width]
                if not semantic15.admissible(before,after):continue
                changes=tuple((i+p,b)for p,(a,b)in enumerate(zip(before,after)) if a!=b)
                if not 1<=len(changes)<=2 or any(text[p] in STOP or b in STOP or near_name(text,p) or near_name(seq,k+p-i)
                        or text[p] in SPECIAL or b in SPECIAL for p,b in changes):continue
                if re.search(r'(?:从|去|叫|在|路|位于|老|小|阿)$',seq[max(0,k-3):k]) and width==2:continue
                if re.search(r'^(?:路|街|县|区|村|站|桥|牌|楼|组|先生|主任|老师|同学|师傅)',seq[j+width:j+width+3]):continue
                proposed=text[:i]+after+text[i+width:]
                if not semantic15.admissible(text,proposed):continue
                possible[proposed]=max((width,changes),possible.get(proposed,(0,())))
    if not 1<=len(possible)<=5:return
    accepted=[]
    for candidate,(width,changes) in possible.items():
        scores=[]
        for p,glyph in changes:
            score=textguard19.masked(editor,text,p,glyph)
            if not score:break
            j=len(clean(text[:p]))
            old=lexical19.frequency(editor,clean(text),j)
            new=lexical19.frequency(editor,clean(candidate),j)
            if old>=6 and (old>=new or not width>=3):break
            if score[0]<(7.35 if len(changes)==2 else 8.3) or score[1]<-1.5:break
            if len(changes)==1 and width<3 and score[0]<11 and not new:break
            scores.append(score)
        if len(scores)==len(changes) and max(z[0]for z in scores)>=8.6:accepted.append(candidate)
    if accepted:
        top=max(accepted,key=lambda y:sum(a!=b for a,b in zip(text,y)))
        if all(all(c in (a,b) for a,b,c in zip(text,top,v))for v in accepted):return top


def tied(editor,text,prior,original):
    """Allow only an existing spelling proposal with independent masked support.
    Keep the punctuation and person/number/safety decisions of the first pass.
    """
    if len(text)!=len(original) or not semantic15.admissible(text,original):return
    changes=[i for i,(a,b) in enumerate(zip(text,original))if a!=b]
    if len(changes) not in (1,2):return
    i=changes[0]
    repeated=len(changes)==2
    if repeated and (changes[1]!=i+1 or original[i:i+2] not in prior+text[:i]):return
    x,y=clean(text),clean(original)
    for p in changes:
        a,b=text[p],original[p]
        if (not HAN.fullmatch(a) or not HAN.fullmatch(b) or a in STOP or b in STOP
                or near_name(text,p) or near_name(original,p)
                or editor.index.distance(a,b)>(.5 if repeated else 0.)):return
        j=len(clean(text[:p]))
        here=lexical19.frequency(editor,x,j)
        other=lexical19.frequency(editor,y,j)
        if here>=5 and not repeated:return
        if not repeated and (a in SPECIAL or b in SPECIAL) and other<6:return
        signal=textguard19.masked(editor,text,p,b)
        if not signal:return
        strength,prob=signal
        if repeated:
            if strength<5 or prob<-.9:return
        else:
            if strength<9.5:return
            if prob<(-3 if other>=5 else -2.):
                # For uncommon compounds the probability is dispersed. Require
                # the unpunctuated context to independently reject the source.
                margin=textguard19.masked(editor,x,j,b)
                if (prob< -5.4 or here or strength<10 or not margin or margin[0]<8.5 or margin[1]< -5.4):return
            if not other and strength<11.5:return
            if here and other<here+4:return
    return original


def review(editor,text,context,terms,proposed,checked):
    value,flags=checked
    if value!=text:
        if INSCRIPTION.search(text) and clean(text)!=clean(value):
            return text,dict(keepInscription=1)
        return checked
    if (not getattr(editor,'semantic',None) or not getattr(editor,'index',None)
        or blocked(text,context,terms) or CAUTION.search(context[-160:]+text)
        or any(flags.get(k) for k in ('keepTerm','keepCritical','keepHistory','keepScope','keepPriorScope',
                                      'keepRelation','keepNumber','keepFact','keepRevisionPause','verbatim','keepSpoken'))
        or any(v and 'fallback' in k.lower()for k,v in flags.items())):return checked
    if not (terms or INSCRIPTION.search(text) or context and INSCRIPTION.search(context[-160:])):
        anchored=recurring(editor,text,context)
        if anchored:return anchored,dict(maskedRepair=1,sourceChecks=3,linkedPronunciation=1)
    if proposed[0]!=text and flags.get('keepEvidence'):
        target=tied(editor,text,context,proposed[0])
        if target:return target,dict(maskedRepair=1,sourceChecks=2)
    # Guarded surface-form disambiguation. Never use inference to complete a
    # number, negative, name, quantity, or unsupported missing field.
    if not any(flags.get(k) for k in ('keepEvidence','keepLiteral','keepContrast','keepRecord',
           'keepIdentity','keepProperName','keepOriginalSpan','keepLexical','keepPunctuation','keepSense')) and not context:
        return checked
    valid=[]
    for e in probe(editor,text,context):
        p=e['pos'];word=e['word']
        target=text[:p]+word+text[p+1:]
        if (e['distance'] or e['named'] or e['protected'] or e['known'] or e['delta']<4 or
            e['mask']<9.0 or e['stable']<6 or e['conf']<-1.35 or
            near_name(text,p) or near_name(target,p) or text[p] in SPECIAL or word in SPECIAL):continue
        if not e['echo'] and (e['old']>=4 or e['new']<5 or e['mask']<13 or not flags.get('keepEvidence')):continue
        if e['echo'] and (e['old']>e['new'] or e['old']>=6 and e['mask']<11):continue
        valid.append(target)
    if len(valid)==1:return valid[0],dict(maskedRepair=1,sourceChecks=3)
    return checked
