"""Local evidence for phonetic repair, restoring clipped words and keeping deliberate repetitions."""
from collections import defaultdict
from difflib import SequenceMatcher
import re

from codec import split
from engine import NOT, STRONG
from lexicon12 import ENTRIES, ACTION

LOOKUP=defaultdict(list)
for entry in ENTRIES:
    LOOKUP[entry.source].append(entry)
WORDS=re.compile('|'.join(sorted(LOOKUP,key=lambda x:(-len(x),x))))
CLAUSE=re.compile('[。？！；?!;\\n]')
QUOTE=re.compile('原句|照抄|照读|逐个字|一个字也|原封不动|写的是|说的是这个字|人名|姓名|名字叫|名叫|叫作|叫做|公司名|地名|全名|昵称|代号|文件名')
CONTRAST=re.compile('分别|二选一|两种写法|还是说|两者|而不是|并非|的区别|区分|怎么写|读作|举例|拼音')
NUMBER=re.compile(r'[A-Za-z0-9_％%￥零〇一两二三四五六七八九十百千万亿]+')
ECHO=re.compile(r'([一-鿿]{2,22})[。！？!?,，；; ][ \t]*\1([^。！？!?\n]{0,24})')
MODAL=re.compile('同意|答应|允许|批准|接受|承诺|拒绝|确定|确认|授权|答复|反对|可以|没问题|没错|知道了|快走|停下|小心|危险')
NEXT=re.compile('^([吗么啊嘛呢呀吧]|是因为|是为了|不代表|之后|的时候|就必须|就得|就要|就该|的意义|的原因|的前提|的朋友|的同学|的条件|的意思|的情况|的家人|的妹妹|的孩子|的父母|的哥哥|的姐姐|的老师|的妈妈|的爸爸|本身|的人|才会|才能|也不|却|但)')
EMPHASIS=re.compile(r'(真的|非常|很久|特别|很多|很少|太多|好久|快点|慢慢|千万|一定|谢谢|加油|太好|很难|很大|很小|好远|赶紧|走开|别动|别说|小心|注意|重要|不行)[，,、 ！!]*\1')
RISK_WORDS=re.compile('让他|把它|必须|应该|不|无|没|(?<![识区分判鉴类性])别|未|禁止|勿|请勿|取消|保留|拒绝|允许|同意|需要|只要|如果|除非')
REWRITE_CUE=re.compile('不对|说错|改口|口误|更正|我是说|应该说|哦不|噢不|我说的是')


def must_keep(before,after,clipped=False):
    """Veto loss of explicit emphasis, a confirmation or a separate answer."""
    if before==after:
        return False
    src=''.join(split(before)[0])
    dst=''.join(split(after)[0])
    if src==dst:
        return False
    for m in EMPHASIS.finditer(before):
        if src.count(m[1])>dst.count(m[1]):
            return True
    for m in ECHO.finditer(before):
        word,tail=m.groups()
        if src.count(word)<=dst.count(word):
            continue
        boundary=before[m.end(1)]
        if clipped and tail.startswith('的时候') and boundary in '，, ':
            continue
        # ASR inserts a question mark even after an unfilled verb or preposition.
        dangling=bool(tail and word.endswith(('还','把','是','在','要','那个','这份','那位','有个','需要','应该','可能')))
        if (NEXT.match(tail) or MODAL.search(word) or boundary in '！!；;' or
                boundary in '？?' and not dangling or
                boundary=='。' and (not tail or tail.endswith('吗') or word.endswith(('了','着','吧'))
                                   or tail.lstrip('，, ').startswith(('所以','因为','但','然后','的，','的朋友','的家人')))):
            return True
    if NOT.findall(src)!=NOT.findall(dst) and not REWRITE_CUE.search(before):
        # Preserve intended negatives while allowing an exact clipped restart.
        diff=SequenceMatcher(None,src,dst,autojunk=False)
        for op,i,j,l,r in diff.get_opcodes():
            if op=='equal' or NOT.findall(src[i:j])==NOT.findall(dst[l:r]):
                continue
            if op!='delete' or not (src[j:].startswith(src[i:j]) or src[:i].endswith(src[i:j])):
                return True
    return False


def senses(s):
    """Generate local spans. Incomplete forms cannot match inside the complete word."""
    for hit in WORDS.finditer(s):
        left,right=hit.span()
        a=s[max(0,left-14):left]
        b=s[right:right+14]
        for e in LOOKUP[hit[0]]:
            if e.target.startswith(e.source) and s.startswith(e.target,left):
                continue
            if e.target.endswith(e.source) and a.endswith(e.target[:-len(e.source)]):
                continue
            if e.source in e.target and e.target in s[max(0,left-1):right+1]:
                continue
            if any(v in a or v in b for v in e.blocks):
                continue
            cues=[v for v in e.cues if v in a or v in b]
            if not cues or CONTRAST.search(a+b) or QUOTE.search(a+b):
                continue
            if any(v in a+b for v in ('还是','或者','而是','不是')) and e.target in a+b:
                continue
            if e.target in ('必须','必需') and not b.startswith(('的','品','用品','遵守','按时','经过','到达')):
                continue
            # Prefix completions must end at a plausible boundary. Never insert
            # inside another word that merely shares the same first characters.
            if e.target.startswith(e.source) and b and not b.startswith((
                    '的','就','时','时间','设置','由','为','是','有','了','需要','以后','后','前','，','可以',
                    '并','好','再','还','能','要','已经','也','吗','会','都','请','与','到','则','中','可','来','不','啊','啦','吧','和','打开','关闭','关掉','之后','完','功能','一下')):
                continue
            yield left,right,e


def compatible(e,a,b):
    # A neighbouring topic alone is not permission to rewrite a valid noun.
    if e.source in ('同事','同室','从时','重视','重拾','充值'):
        return bool(re.match('(?:的)?(?:次数|间隔|上限|策略|机制|失败|延迟)',b))
    if e.source in ('公司','公式'):
        return not (e.source=='公司' and b.startswith(('里','内部','要求','规定','安排','研发','财务','员工','地址','老板','名称','上班','的')))
    if e.source=='复合':
        return not b.startswith(('型','物','材料','肥','板','词','数'))
    if e.source=='语言':
        return not b.startswith(('能力','处理','表达','理解','学','模型','交流','类型','选项','设置','环境','本身'))
    if e.source=='相应':
        return not b.startswith(('的','地','人员','安排','措施','处理','调整','变化','要求','工作'))
    if e.source in ('做客','作客','在说','再说'):
        return any(a.endswith(c) for c in e.cues) or b.startswith(('话','什么'))
    if e.source in ('服务区','超市','案件','进城','现成','复合','地质','日记','意见','反应','反映'):
        if re.search('逛|人家|回到|小区|出发|我们家|家门口|有家|那家|隔壁|公路|出口|离开',a):
            return False
    return True


def verify_slots(words,marks,judge,stats):
    """Request a second, explicitly conditioned reading of a short context."""
    plain=''.join(t if len(t)==1 else '□' for t in words)
    offset=0
    for end in range(1,len(words)+1):
        if end<len(words) and not CLAUSE.search(marks[end-1]):
            continue
        piece=plain[offset:end]
        groups=defaultdict(list)
        for a,b,e in senses(piece):
            if compatible(e,piece[:a],piece[b:]):
                groups[a+offset,b+offset].append(e)
        for (i,j),options in groups.items():
            if len(options)!=1 or any(marks[i:j-1]):
                continue
            if stats['lexicalChecks']>=8:
                return
            e=options[0]
            start=max(offset,i-14)
            stop=min(end,j+14)
            stats['lexicalChecks']+=1
            stats['generated']+=1
            changes,posterior=judge(words[start:stop],marks[start:stop],i-start,e)
            confidence=max([p for a,b,t,p in changes if a==0 and b==j-i and t==ACTION]+[0.])
            score=float(posterior[:j-i,2].mean())
            if score<.76 or confidence<.66:
                stats['uncertain']+=1
                continue
            yield i,j,e.target
        offset=end


def safe_change(text,result):
    for rule in (NUMBER,STRONG,RISK_WORDS):
        if rule.findall(text)!=rule.findall(result):
            return False
    return True


def wrong_sense(source,result):
    """The legacy fast editor must also obey a competing local sense."""
    if source==result:
        return False
    for hit in WORDS.finditer(source):
        s=hit[0]
        if result.count(s)>=source.count(s):
            continue
        a=CLAUSE.split(source[max(0,hit.start()-16):hit.start()])[-1]
        b=CLAUSE.split(source[hit.end():hit.end()+16])[0]
        for e in LOOKUP[s]:
            if result.count(e.target)>source.count(e.target) and (
                    any(v in a or v in b for v in e.blocks) or
                    CONTRAST.search(a+b) or QUOTE.search(a+b) or ('还是' in a+b and e.target in a+b)):
                return True
    return False
