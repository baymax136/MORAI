"""Check the relation between the two mentions before completing a noun.

A high span probability identifies their spelling, but alone cannot tell
whether they denote the same thing. Apply the veto to inherited edits too.
"""
import re
from phonetic13 import clean
from recovery17 import changed_region

PAUSE=re.compile('[。？！；，,;.!?\n]+')
META=re.compile(r'听写|默写|拼读|字词|辨析|形近字|选择题|对联|填空|造句|例句|标点符号|'
                r'第[一二三四两\d](?:行|句|段|种写法).{0,32}第[一二三四两\d](?:行|句|段|种写法)')
KIN=re.compile('(?:是|叫)(?:我|他|她|咱|你|我们家|我家)(?:的)?(?:爸|妈|爷|奶|哥|姐|弟|妹|姑|舅|叔|伯|婶|表|堂|儿子|女儿|同学|同事|朋友|亲戚|爱人|对象)')
OPPOSITION=re.compile(r'却|反倒|反而|倒是|相反|但是|而且另|至于|一个也|只有前|恰好相反|另外[一还]|'
                      r'则(?:要|得|不|有|是|在|已|可以|还)|(?:另|再)一[台种只件个家杯套份间张条组位]|各买|两家|两边|两种|另买')
NEGATED=re.compile('还没|还不|都没|没呢|还未|才刚|没(?:交|付|来|到|买|开|寄|写|拿)(?:呢|过|$)')
FINISHED=re.compile('办好|已经|到了|好了|买了|拿了|买过|找到|找到了|了$|完了|交过|收到|寄出|处理完')
OLDER=re.compile(r'上个?(?:学期|季度|星期|周|月|礼拜)|去年|前年|以前|原来|之前|上回|上次|过去')
UPCOMING=re.compile(r'打算|准备|有空|抽空|下次|明年|明天|这个?月|现在|以后|这次|这回|下个?(?:学期|季度|星期|周|月)|换季')
MUTUAL=[(NEGATED,FINISHED),(OLDER,UPCOMING),
        (re.compile('免费|免单|零元'),re.compile('收费|收钱|付费|涨价|降价')),
        (re.compile('休息|闭馆|歇业|关门|关了|不开'),re.compile('营业|开了|开放|排队')),
        (re.compile('前[边面]|先[到去把选看]|左手边|左边|左侧|前一[个家]'),re.compile('后[边面]|再[到去把选看]|右手边|右边|右侧|后一[个家]')),
        (re.compile('前台|一楼|楼上'),re.compile('二楼|楼下'))]
SUBJECT=re.compile('(?:^|[这那是])([你我他她咱您](?:们|家)?)(?:那|这|家|的|带|买|想|去|用|说|要|订|看|在|拿|挑|选|有|做|住|问|找|去过|去了)')
MANY=re.compile(r'(?:[一二三四五六七八九十两几\d]+|这|那)(?:[套台间份辆位家所支张个只件本杯双座盒栋条]|小?包|大?箱)')
LABEL=re.compile(r'(?:写的?是|写着|名为|叫|指的是|名字是|抬头是|名片上|名字叫|标题|拼成|姓|念作|指的是)')


def distinction(text,context=''):
    source=(context[-110:]+'。' if context else '')+text
    if META.search(source) or KIN.search(source) and source.count('是')>=2:
        return True
    return False


def conflict(left,right):
    if OPPOSITION.search(left) or OPPOSITION.search(right):
        return True
    if any((a.search(left) and b.search(right)) or (a.search(right) and b.search(left))
           for a,b in MUTUAL):
        return True
    if LABEL.search(left) and LABEL.search(right):
        return True
    a,b=SUBJECT.search(left),SUBJECT.search(right)
    if (a and b and a[1][0]!=b[1][0] and not re.search('你[们]?[这那](?:儿|边|里)',left+right)
            and (a[0][-1]==b[0][-1] or re.search('我[的家]|他[的家]|她[的家]|你[的家]',left+right))):
        return True
    n,m=MANY.findall(left),MANY.findall(right)
    if n and m and n[-1]!=m[-1] and not re.search('这|那',n[-1]+m[-1]):
        return True
    return False


def veto(text,proposal,context=''):
    """Only compare clauses linked by at least two common content glyphs.

    Use offsets in the *original* string. An expanded mention which was never
    spoken must not count as corroborating the other one's spelling.
    """
    a,b=clean(text),clean(proposal)
    if a==b:
        return False
    if distinction(text,context):
        return True
    if len(a)>480 or len(a)>len(b):
        return False
    origin=context[-120:]
    paragraphs=PAUSE.split(text)
    start,end,stop=changed_region(a,b)
    if start<0 or stop<start or (end!=start and end-start>3):
        return False
    at=0
    for index,clause in enumerate(paragraphs):
        old=clean(clause)
        place=start-at
        if 0<=place<len(old) and end<=at+len(old):
            break
        at+=len(old)
    else:
        return False
    token=b[start:stop]
    replacement=old[:place]+token+old[end-at:]
    left=paragraphs[:index]+paragraphs[index+1:]+(PAUSE.split(origin) if origin else [])
    for other in left:
        if len(other)<2 or not conflict(clause,other):
            continue
        donor=clean(other)
        # Three or more shared characters including the contested interior.
        for i in range(min(4,place)+1):
            for j in range(min(4,len(old)-(end-at))+1):
                if i+j<2 and len(token)<3:
                    continue
                sample=replacement[place-i:place+len(token)+j]
                if len(sample)>=3 and sample in donor:
                    return True
    return False


def anchored(text,prior,alternative,trace):
    """One exact donor beats a competing speculative edit of that very donor.

    Never combine an unsupported edit with a copy operation or pick a copy
    across an unrelated edit. A different occurrence is not its own proof.
    """
    if (not trace.get('referenceCopy') or trace.get('referenceConfidence',0)<.995
            or trace.get('referenceBoundary',-1)<-.13 or not 2<=trace.get('textCharacters',0)<=8
            or trace.get('externalContext') or len(text)>94):
        return False
    i,j,k=changed_region(text,alternative)
    if i!=j or k-i<2 or i<1 or i==len(text):
        return False
    m,n,t=changed_region(text,prior)
    if n-m>2 or t-m>8:
        return False
    if m<=i+1 and i-1<=n and m<=n and text[m:n]!=prior[m:t]:
        return True
    word=alternative[i-1:k+1]
    return bool(len(prior)==len(text) and n-m==1 and text.count(word)==1
                and text.index(word)<m<text.index(word)+len(word)-1)
