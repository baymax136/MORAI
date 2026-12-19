"""Stop a fluent rewrite from changing the identity of an attested string.

Targets marked as literal take precedence even when an earlier surface
form has a much higher language score. A description of the *source*
(e.g. a sign seen on the road) does not make an entire document literal.
"""
import re
from phonetic13 import clean
from recovery17 import changed_region

EXACT=re.compile(r'原稿(?:里|上|中)?(?:是|写|印|念|读|就)|原件上|原书上|原始写法|原来的写法|'
                 r'听写|默写|照写|照录|逐字|照抄|原话|一个字都|别改|不要改|一字不改|照念|'
                 r'刻意(?:用|写|念|读)|故意(?:拼|读|念|写|用)|保留.{0,10}(?:字|拼写|叫法|写法)|'
                 r'错字示例|故意错|示范错|字面|谐音|怎么拼|怎么读|字词辨析|一字不能|字都别')
TOPIC=re.compile(r'(?:另|又|还)有一?个(?:新|别的|类似的|新的)?(?:任务|项目|产品|牌子|方案|工作组|称呼|例子|代号|名字|版本|品牌|话题|公司|活动|部门)')
TITLE=re.compile(r'商标|品牌名|招牌名|专有名词|艺名|笔名|原名|公司名|歌名|项目名|题名|片名|商品名|书名|店名|型号|'
                 r'全名|别称|昵称|网名|用户名|署名|笔画|刻着|标签上|落款|签名|收件人|人名|名字|称号|地名|站名|别名|学号|'
                 r'姓名|人称|绰号|代号|叫作|字样|那位|这位|名片|他叫|她叫|我姓|你姓|他姓|她姓|姓氏')
SURNAMES=('赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹喻柏水窦章'
          '云苏潘葛奚范彭郎鲁韦昌马苗凤花方俞任袁柳鲍史唐费薛雷贺倪汤殷罗郝邬安常乐于傅齐伍'
          '余元顾孟平黄和穆萧尹姚邵汪祁毛狄米贝明臧计伏成戴宋庞熊纪舒屈项祝董梁杜阮蓝闵席季'
          '贾路江童颜郭梅盛林钟徐邱骆高夏蔡田樊胡凌霍虞万支柯管卢莫房裘缪解宗丁宣邓单洪包'
          '左石崔吉龚程邢裴陆荣翁荀甄封储段富侯牛温庄阎连习古聂迟廖刘艾曾肖叶龙贾邝苏付')
NAME=r'(?:[小老阿]?['+SURNAMES+r'][一-鿿]{1,2}|(?:欧阳|司马|上官|夏侯|诸葛|慕容|长孙|司徒)[一-鿿]{1,2})'
PEOPLE=re.compile(r'(?:我(?:还|也)?(?:看见|碰到|遇到|联系|听到|提到|见到|认识|问过)(?:的|了)?(?:是)?|'
                  r'(?:介绍|让|请|去找|告诉|通知|找到|交给|麻烦|请问|找|有请|是|见过|那就是|从|跟|与|和|给)|^)'
                  r'('+NAME+r')(?:都|也|又|还|刚刚?|已经|刚才|一直|今天|那天|明天|昨天|现在|马上|以后|本人|上次|这次|当时|一会儿)?'
                  r'(?:都?在|来了?|走了?|回|去|进了|等|出发|已经|到了|住|说|跟|回复|表示|负责|签|参加|出席|写|提|报名|联系|'
                  r'老师|同学|同事|女士|先生|师傅|教授|总监|主任|校长|经理|律师|护士|医生|同意|反对|点头|答应|没来|也|还|本人|认识|请假|接手|值班|在场)')
SEP=re.compile(r'[，,。！？；、\s?!;：:]+')
HAN=re.compile('[一-鿿]{3,}')
COMMON=set('了的过个着和也可要我们你他她它不是没有为这那来去到里又很会该与和只能都还能在上下就将被给说后前中用把对')


def entity(text,where,until):
    """Inspect only the label and person frame of the changed span."""
    start=0
    for stop in SEP.finditer(text):
        if stop.start()>=where:break
        start=stop.end()
    end=SEP.search(text,until)
    clause=text[start:end.start() if end else None]
    if TITLE.search(clause):return 'keepLabel'
    for match in PEOPLE.finditer(clause):
        if start+match.start(1)<=where<start+match.end(1):
            return 'keepIdentity'


def repeated(x,y,i,history):
    """Two forms already present and one repeated, with shared anchors."""
    for j in range(max(i-2,0),min(i+1,len(x)-2)):
        left=x[j:j+3]
        right=y[j:j+3]
        if (left==right or not HAN.fullmatch(left+right) or len(set(left)-COMMON)<2):continue
        u,v=history.count(left),history.count(right)
        if u and v and u+v>=3:return True
    return False


def reason(text,prior,value):
    if value==text:return
    x,y=clean(text),clean(value)
    if x==y:return
    context=prior[-384:]
    if EXACT.search(text) or EXACT.search(context):return 'verbatim'
    source=context+'。'+text
    if re.search(r'(?:[这那]位|他俩|她俩|两位|名单上|这一名|那一名)(?:姓|同学|是|老师|叫|说|也|朋友|也在)',source):
        return 'keepIdentity'
    if TOPIC.search(text) or TOPIC.search(context):return 'keepScope'
    if len(x)!=len(y):
        i,j,k=changed_region(text,value)
        return entity(text,i,j)
    if len(text)==len(value):
        for i,(a,b) in enumerate(zip(text,value)):
            if a==b or not ('一'<=a<='鿿' and '一'<=b<='鿿'):continue
            why=entity(text,i,i+1)
            if why:return why
    else:
        i,j,k=changed_region(text,value)
        why=entity(text,i,j)
        if why:return why
    for i,(a,b) in enumerate(zip(x,y)):
        if a!=b and repeated(x,y,i,source):return 'keepCompeting'


