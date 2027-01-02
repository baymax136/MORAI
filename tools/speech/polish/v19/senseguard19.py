"""Final ambiguity vetoes for the *text-only* faithful path.

A decoder prior cannot tell an omitted modifier from a complete short
description. A word being more frequent also does not settle a homophone.
No result is generated here. A veto returns the original input verbatim.
"""
import re
from audio18 import clean,GLYPH
from literalspan19 import SURNAMES,changed_region
from lexical19 import attested,frequency

# Invertible relations are distinct even in two neighboring, almost
# identical noun phrases. Neither side may be harmonized to the other.
OPPOSITE=('买卖','借贷','寄收','起止','入出','前后','左右','上下','正反','男女','东西','南北',
          '有无','是否','开关','进退','给收','来去','胜负','增减','甲乙','供需','借还','存取',
          '推拉','输赢','收发','收付','升降','换退','早晚','生熟','长短','远近','快慢','新旧','单双',
          '先后','攻守','亲疏','高低','父母','姐弟','兄妹','内外','公私','分合','起落','启停')
PAIRS=frozenset(a for pair in OPPOSITE for a in (pair,pair[::-1]))
VERB=frozenset('提买卖读说看开收发装带送拿记写跑试穿画做用交给见学拍修查签推存办谈留定起走学选测算找报印吃租查想拉喊听改换进回坐放转带取排去想')
MATERIAL=frozenset('棉麻丝毛线纱绒羊布绸锦绢真皮革竹木铁铜钢铝银金塑胶漆纸布泥茶米鱼水面粉玻釉石陶瓷橡碳炭硅沙砂土锡锌锰钛铅铬')
PRODUCT=frozenset('料线衣布片纸丝带绳纤板漆胶盒粉芯球面套袋壳底皮带管杆盒片罐箔杯网条针板布')
NICK=re.compile(r'(?:老|小|阿|大)(['+SURNAMES+r'])')
ROLE=re.compile(r'先生|女士|大夫|同学|助理|经理|导游|律师|小组|师傅|课堂|老师|团队|专栏|医生|主播|频道|节目|讲堂|教授|工作室|主持|主任|同事|学长|护士|会计|教练|奶奶|叔叔|阿姨|师兄|师姐|姐姐|哥哥')
# Partial script conversion in code-switching is not a spelling repair.
# Do not force an otherwise traditional transcript into mixed orthography.
TRADITIONAL=set('們這說對來麼個開關還時會經間應願請歡練習驗測詞彙體對發現錄專職聲與聽講話語後種過項頭從寫學灣裡線標規臺實讓電腦龍風雲數據轉運動攝環節閱讀屬處動為內業車門總廣場圍輸條確網書圖覽據訊報務東時長點們')
ASPECT=re.compile(r'(?:到|至)(?:現在|现在|目前|今日|今天|如今|当时|當時|这会儿|那会儿|那天|这天|最后|最终|后来|那时|那时候|什么时候|此刻|凌晨|晚上|中午|上午|下午|深夜|天黑|明天)')
ADDRESS=re.compile(r'(?:找|见|请|让|陪|叫|给|问|找过|约了|告诉|上次|跟|麻烦|通知|联系|认识|拜访|碰见)$')


# A mid-sentence "呢" can mark a topic. An inserted stop can split a
# single noun or force a question. Neither change shows up in normalized CER.
# Preserve hard breaks already chosen by the speaker or recognizer. Continue
# to allow sentence-final punctuation on bare dictation.
BREAK=re.compile(r'[。.!！？?；;]')
LATIN_DOT=re.compile(r'(?<![a-zA-Z])(?:[a-zA-Z]\.){2,}|[a-zA-Z]{1,5}\.(?=\s*[a-zA-Z])')
QUANTITY_MARK=re.compile(r'(?<=[零〇一二三四五六七八九十\d])[.．:：/+\-−%％](?=[零〇一二三四五六七八九十点\d])')


def protected_breaks(s):
    def kind(c):
        if c in '?!！？':return 'q'if c in '?？'else 'exclamation'
        return 'semi'if c in '；;'else 'period'
    n=0
    found=[]
    for c in s:
        if GLYPH.fullmatch(c):n+=1
        elif BREAK.fullmatch(c):found.append((n,kind(c)))
    return tuple(found)


def changed_breaks(text,value):
    if (LATIN_DOT.findall(text)!=LATIN_DOT.findall(value) or
            QUANTITY_MARK.findall(text)!=QUANTITY_MARK.findall(value)):
        return True
    before,after=protected_breaks(text),protected_breaks(value)
    if before==after:return False
    n=len(clean(text))
    if not before and len(after)==1 and after[0][0]==n:return False
    return bool(before or re.search('[，、,：:]',text)or
                any(position<n and k in ('q','exclamation')for position,k in after))


def repeated_source(x,i):
    # A phrase twice present in an unsegmented draft and once as a
    # substring of a longer one is not an interrupted pronunciation.
    for n in (6,5,4):
        for a in range(max(i-n+1,0),min(i,len(x)-n)+1):
            token=x[a:a+n]
            if len(set(token))>=3 and x.count(token)>=3:
                return True
    return False


def reason(editor,text,prior,value):
    if text==value:return
    x,y=clean(text),clean(value)
    if not x:return
    if x==y:
        if changed_breaks(text,value):return 'keepPunctuation'
        return
    i,j,k=changed_region(x,y)
    if i==j<k:
        length=k-i
        # Single-character predicate plus aspect marker or nominalizer
        # can be complete. No isolated common collocation overrides it.
        if (length==1 and 0<i<len(x) and x[i-1] in VERB and x[i]in'的了着过'
                and not attested(x,y,i,k,prior)):
            return 'keepPredicate'
        if (length==1 and 0<i<len(x) and x[i-1] in VERB and ASPECT.match(x,i)
                and not attested(x,y,i,k,prior)):
            return 'keepPredicate'
        if length>=3 and not prior and repeated_source(x,i):return 'keepRepeated'
        return
    if len(x)!=len(y):return
    for p,(a,b) in enumerate(zip(x,y)):
        if a==b:continue
        if a+b in PAIRS:return 'keepDirection'
        if (a in TRADITIONAL and b not in TRADITIONAL and
                (re.search('[A-Za-z]{2}',x) or sum(ch in TRADITIONAL for ch in x)>=2)
                and not attested(x,y,p,p+1,prior)):
            return 'keepScript'
        if (p and NICK.fullmatch(x[p-1:p+1]) and
                (ROLE.match(x,p+1) or ADDRESS.search(x[:p-1]) or
                 re.match('在|也|是|说|还|讲|去|拿|想|跟|和|明天|刚才|马上|本人',x[p+1:]))):
            return 'keepIdentity'
        if (p+1<len(x) and x[p+1]==y[p+1] and x[p+1]in PRODUCT and a in MATERIAL and b in MATERIAL
                and not attested(x,y,p,p+1,prior)):
            return 'keepMaterial'
    if not (j==k==i+1 and not attested(x,y,i,k,prior)):return
    if (x[i]in'又也才再' and i and i+2<len(x)
            and frequency(editor,x,i+1)>=5 and clean(prior).count(y[max(0,i-1):k])==0):
        return 'keepScope'
    # Prefer an already established word over a more common word of
    # the same extent. A verified longer expression is handled upstream.
    if min(frequency(editor,x,i),frequency(editor,y,i))>=5:
        for a in range(max(i-3,0),i+1):
            for b in range(i+1,min(len(x),a+4)+1):
                if b-a<2:continue
                left=editor.index.words.get(x[a:b],0)
                right=editor.index.words.get(y[a:b],0)
                if min(left,right)>=5 and editor.index.distance(x[i],y[i])==0:
                    if any(editor.index.words.get(y[u:v],0)>=5 and
                           editor.index.words.get(x[u:v],0)<4
                           for u in range(max(0,a-2),a+1)
                           for v in range(b,min(u+4,len(x))+1)if v-u>b-a):
                        continue
                    return 'keepAlternative'
