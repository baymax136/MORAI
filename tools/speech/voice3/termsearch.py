"""Bounded, opt-in terminology search for *finished* speech.

The recognizer exposes words, not calibrated confidence. Look for a weak
lexical fit, a product homophone or a term introduced by the speaker. Never
ask a search engine to rewrite a sentence or accept a generated completion.
"""
import concurrent.futures as futures
from collections import Counter, OrderedDict
from dataclasses import dataclass
import http.client
import json
import re
import select
import ssl
import threading
import time
from urllib.parse import urlencode
from unicodedata import normalize

import chipnames
import modelcodes

# No redirects, account cookies, system proxy credentials or configurable
# URLs. Only the fixed endpoint adapters below ever see a query string.
PROVIDERS = ('baidu', 'bing')
LIMIT = 24 * 1024
MAX_TERMS = 2
BUDGET = .44
APPROVED_TTL = 3600
COLD_LIMIT = .78  # only inside a previously blocking editor warm-up
_context = None
_context_lock = threading.Lock()
PRIVATE = re.compile(
    r'机密|保密|隐私|私密|私有|敏感|不公开|内部|私下|(?:不|别|禁止|无需|勿).{0,5}(?:搜|查|上网|联网|上传|外传)|'
    r'(?:只|仅)(?:在|用)?本地|本地处理|离线|密码|口令|令牌|公钥|私钥|密钥|验证码|证件|身份证|手机号|电话|联系|通讯录|微信号|邮箱|邮件地址|'
    r'住址|地址|门牌|定位|家庭|家里|老家|姓名|人名|朋友|同事|老板|同学|老师|先生|女士|医生|患者|病历|病情|'
    r'经理|家人|亲戚|师傅|孩子|亲友|同桌|名叫|名字叫|[我他她它]叫|真名|姓[一-鿿]|工号|客户|账户|帐号|账号|合同|收据|付款|转账|'
    r'银行卡|订单|编号|序列号|仓库|代号|项目名|公司名|文件名|文件夹|路径|服务器地址|住在|住的|居住|学号|病人|诊断|'
    r'[一-鿿](?:街道|小区|公寓|大厦|胡同|单元楼)|[一-鿿]{2,5}路[，。！？!?\s\d号]|'
    r'抄录|照读|逐字|保留原|原封|原文|不要改|别改|拼写|同音|谐音|故意|原话|开玩笑|虚构|自创|自己起|我取的|'
    r'http|www\.|api[ _-]?key|secret|token|password|ssh-|[\\/@#=<>_$%\x60“”‘’「」『』"《》]|'
    r'(?:[0-9０-９零〇幺一二三四五六七八九][\s.-]*){6,}', re.I)
SUFFIXES = (
    '神经网络','大语言模型','操作系统','编程语言','数据库','研究院','研究所','博物馆','图书馆',
    '风景区','自然保护区','国家公园','大学','学院','科学院','天文台','出版社','协会','景区','古镇','公园',
    '高铁站','火车站','博览会','音乐节','奖项','文学奖','电影节','主义','学派','学说','理论','思想',
    '定律','定理','猜想','悖论','不等式','变换','方程','函数','系数','公式','算法','法则','概率','分布',
    '原理','效应','现象','反应','结构','材料','元素','粒子','信号','协议','框架','架构','操作符','编译器',
    '处理器','显卡','芯片','网卡','路由器','交换机','传感器','模型','引擎','软件','浏览器','测试','网络',
    '成语','典故','方言','俚语','术语','缩写','热梗','梗','曲线','常数','定则','方程组','变换器',
    '物理学','经济学','心理学','运动会','锦标赛','博览园','遗址','大剧院','美术馆','交响曲',
    '设计模式','编程','函数库','开发板','开源项目','编程框架','文件系统','语言模型','偏差','矩阵','空间站',
    '均衡','古城','实验','过滤器','学习法')
SUFFIX = re.compile('|'.join(map(re.escape, sorted(SUFFIXES,key=len,reverse=True))))
# Extract the lexical item, not its speaker, consumer, nearby action or place.
BREAK = re.compile(
    r'[^一-鿿]|(?:什么是|什么叫做?|叫做?|叫作|所谓|关于|这个|那个|有个|一个|学习|研究一下|研究|了解|'
    r'介绍|解释|讲解|分析|查一下|比较|对比|请教|怎么用|怎么说|听说|知道|理解|一下|再说|先讲|再讲|听过|'
    r'来自|提到|据说|想问|请问|采用|使用|符合|讨论|我们|大家|还有|相关|试试|去了|参观|说说|什么|'
    r'今天|先来|现在|讲讲|谈谈|问问|我|你|他|她|到|在|去|从|想|把|是|的|用|和|与|或|跟|及|对|讲|说|查|有|学|看|聊|找|按|要|叫|问)')
CUE = re.compile(
    r'(?:什么是|什么叫做?|什么叫作|介绍一下|请解释|解释一下|这个词叫|这个术语叫|有个词叫|'
    r'有个成语叫|有个梗叫|有个概念叫|有个地方叫|这种现象叫|这个概念叫|这个词是|有个说法叫|有个典故叫|'
    r'查一下|搜一下|了解一下|讲一下|听说过|学习一下|介绍下|讲解一下|聊聊|讨论一下|今天的主题是|'
    r'我们学习|今天学习|接下来讲|我们研究|讲一讲|讨论的是|大家常说的)'
    r'([一-鿿]{2,10}?)(?=这个(?:词|梗|概念)|[呢吗啊吧]?[，。！？!?、；;\n ]|[呢吗啊吧]?$)')
POST = re.compile(r'是什么意思|是什么梗|是什么|指什么|这个(?:概念|术语|地名|成语|词|梗|说法|典故)|的定义')
FILLER = re.compile(
    r'我|你|您|他|她|它|咱|这|那|哪|谁|什么|怎么|多少|时候|今天|昨天|明天|周末|下午|明年|刚才|事情|'
    r'先别|别发|请|已经|现在|一下|还是|不是|不要|不想|不对|只有|可以|需要|说话|名字|人家|'
    r'聊天|发给|视频|照片|文件|会议|计划|任务|录音|报告|内容|情况|应该|感觉|没事|没关系|'
    r'工作|上班|下班|回家|公司|办公室|部门|同事|吃饭|出去|回来|进度|通知|安排|发送|收到|确认|检查|'
    r'昨晚|上午|中午|晚上|时间|最近|刚刚|快点|朋友|孩子|家庭|附近|周边|门口|'
    r'项目|方案|流程|下载|打开|尽快|完成|联系|交付|设置|用户|自己|回归|功能测试|质量检查|'
    r'上线|更新|直播|付款|天气|哪里|车票|路线|回头|打算|几点|结果|或者|'
    r'^((?:司马|欧阳|诸葛|上官|慕容|夏侯|东方|南宫|皇甫|令狐|公孙)[一-鿿]{1,2}|'
    r'[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张孔曹刘胡林黄高梁郭马罗]小[一-鿿])|'
    r'^(?:老|阿|某|各位|小[张王李陈刘林赵周孙钱吴黄]|新款|国产|这种|所有|各种|最新|自己|自研|手机|电脑|这个|那个|一[点些个家])'
    r'|[吗嘛呢吧啊哦嗯呀啦了着过去在的说想先让确要做用给帮把和与或还是而不能太更很没有第]|'
    r'[一二两三四五六七八九十〇幺百千万亿]')
COMMON = frozenset(('直接','如果','只要','怎么','容易','信号增强','电池管理','快充','充电','自研','自动化','端到端','集成','兼容性',
                    '大语言','大型语言','人工智能','高清','线上','本地','电脑端','安卓端','手机端','通用','多模态',
                    '北京','上海','深圳','广州','杭州','清华','复旦','南京','山东','浙江','四川','局域网','功能'))
# A short unqualified Chinese name is indistinguishable from a personal name.
# Short stems need an explicit technical or public category, never proximity
# to a verb such as "介绍一下" alone.
SHORT_TERM = re.compile(r'(?:感|梗|论|学|法|仪|器|素|酶|值|律|态|化|派|族|性|效应|主义|定理)$')
BARE_TOPIC = re.compile(r'(?:量子|神经|卷积|机器|深度|语义|光学|数学|人工|电子|大气|天体|力学|概率|分子|基因|'
                        r'计算机|编程|程序|显存|芯片|信号|光子|粒子|函数|拓扑|网络|电磁|算法|力场|相对论)')
TERM_BOUNDARY = re.compile(r'[，,。！？!?\n；;、]|(?:这个|那个|其实|关于|讨论|介绍|分享|研究|学习|聊聊|提到|说起|'
                           r'了解|解释|讲解|分析|一下|是什么|是什么意思|的概念|的意思|的原理|什么是|今天|还有|然后|和|与)')
# No changes to numbers, polarity, instructions or pronouns, even within a span.
FROZEN = frozenset('一二三四五六七八九十两零〇幺百千万亿第不无未非别没禁勿仅必我你您他她它咱上下来去前后年月日点时周分钟')
HAN = re.compile('[一-鿿]+')
QUERY = re.compile(r'(?:[a-z]{2,45}(?:'+SUFFIX.pattern+r')?|小米xuanjie(?:O1|O3|O100|D100|T1))')
ACADEMIC = frozenset(('定理','算法','变换','方程','方程组','法则','定律','均衡','猜想','公式','效应','常数','原理','分布','不等式'))
PUBLIC_SITE = frozenset(('景区','风景区','博物馆','国家公园','古镇','古城','遗址','大学','天文台'))
PUNCT = re.compile(r'[，。！？、,.!?”“\s]')


@dataclass(frozen=True)
class Candidate:
    start:int
    word:str
    suffix:str=''
    code:str=''
    heard:str=''
    # The source range always covers just the stem; category letters, suffix
    # and numbers are context and are never copied from a remote response.


def _before(text, pos):
    return BREAK.split(text[max(0,pos-24):pos])[-1]


def eligible(text,terms=()):
    if not text or len(text)>3200:
        return False
    compact=re.sub(r'[\s\u200b-\u200d\ufeff，,。]+','',normalize('NFKC',text))
    return (not PRIVATE.search(text) and not PRIVATE.search(compact)
            and not chipnames.AS_WRITTEN.search(compact)
            and not any(t and (t in text or ''.join(t.split()) in compact) for t in terms))


def replay_span(text,lexicon):
    """One weakly grounded eponym in a short clause, not general prose."""
    for m in SUFFIX.finditer(text):
        if m[0] not in ACADEMIC:
            continue
        word=_before(text,m.start())
        if not 2<=len(word)<=4 or not HAN.fullmatch(word) or word in COMMON:
            continue
        # A time phrase can sound like a foreign name. Only consider it
        # in a question explicitly asking for the meaning of the whole term.
        question=POST.match(text,m.end())
        if not question and (FILLER.search(word) or word in lexicon.words or
                             any(word[i:i+2] in lexicon.words for i in range(len(word)-1))):
            continue
        return Candidate(m.start()-len(word),word,m[0])
    return None


def hearing(text,item,views,lexicon):
    """Allow the second ASR spelling to guide a search, never to edit alone."""
    if not item or len(views)!=2:
        return ''
    first,second=(PUNCT.sub('',s) for s in views)
    raw=PUNCT.sub('',text)
    i=len(PUNCT.sub('',text[:item.start]))
    end=i+len(item.word)
    if (first!=second or len(raw)!=len(first) or raw[:i]!=first[:i] or raw[end:]!=first[end:]):
        return ''
    other=first[i:end]
    if other==item.word or not HAN.fullmatch(other) or FILLER.search(other) or PRIVATE.search(other):
        return ''
    changed=[(a,b) for a,b in zip(item.word,other) if a!=b]
    if len(changed)>2:
        return ''
    different=0
    for index,(a,b) in enumerate(zip(item.word,other)):
        if a==b:
            continue
        inner_sound=b=='必' and 0<index<len(other)-1 and lexicon.same_sound(a,b)
        time_sound=a=='时' and POST.match(text,item.start+len(item.word+item.suffix))
        if (b in FROZEN and not inner_sound) or (a in FROZEN and not time_sound):
            return ''
        if lexicon.same_sound(a,b):
            continue
        # One uncertain initial (e.g. l/r) is only admissible when both
        # full decodes and both dictionaries independently support it.
        x,y=lexicon.primary.get(a,''),lexicon.primary.get(b,'')
        if len(other)<3 or len(x)<3 or x[1:]!=y[1:] or {x[0],y[0]}!={'r','l'}:
            return ''
        different+=1
    return other if different<=1 else ''


def disputed(word, alternatives, lexicon):
    """A previous local partial disagrees on one sound-alike character."""
    n=len(word)
    for partial in alternatives:
        for i in range(len(partial)-n+1):
            other=partial[i:i+n]
            if other==word or not HAN.fullmatch(other):
                continue
            diff=[(a,b) for a,b in zip(word,other) if a!=b]
            if len(diff)==1 and lexicon.same_sound(*diff[0]):
                return True
    return False


def candidates(text, lexicon, terms=(), alternatives=(), views=()):
    if not eligible(text,terms):
        return ()
    alternatives=tuple(p[-160:] for p in alternatives[-4:] if isinstance(p,str))
    items=[]
    # One spelling can occur repeatedly. Spend the two-query budget on
    # distinct terms and apply a decision only to equally qualified spans.
    distinct=set()
    def add(start,word,suffix='',code='',explicit=False,heard=''):
        if not (2<=len(word)<=9 and HAN.fullmatch(word)):
            return
        if FILLER.search(heard or word) or word in COMMON:
            return
        if '零' in word and not (word=='图零' and suffix=='测试'):
            return
        if not code and not suffix and (len(word)<3 or len(word)==3 and not SHORT_TERM.search(word)):
            return
        if len(word)==2 and not (code or len(suffix)>=2):
            return
        key=(word,suffix,code,heard)
        if len(distinct)>=MAX_TERMS and key not in distinct:
            return
        if not code and not heard:
            familiar=word in lexicon.words or word+suffix in lexicon.words
            if not suffix:
                familiar |= any(word.endswith(s) and word[:-len(s)] in lexicon.words for s in SUFFIXES)
            if (familiar or not (suffix or explicit or BARE_TOPIC.match(word))) and not disputed(word,alternatives,lexicon):
                return
        if text[start:start+len(word)]!=word:
            return
        item=Candidate(start,word,suffix,code,heard)
        if not any(x.start<start+len(word) and start<x.start+len(x.word) for x in items):
            items.append(item)
            distinct.add(key)

    if views:
        item=replay_span(text,lexicon)
        heard=hearing(text,item,views,lexicon)
        if heard:
            add(item.start,item.word,item.suffix,heard=heard)
    # A known manufacturer and a genuine code anchor a candidate even when
    # the brand itself was misheard. A bare zero never becomes letter O.
    for m in chipnames.FAMILY.finditer(text):
        if m['family'] in ('玄戒','澎湃') or not HAN.fullmatch(m['family']) or chipnames._skip(text,m):
            continue
        if not re.search('小米|Xiaomi',chipnames._local(text,m),re.I):
            continue
        code=chipnames._ascii(m['prefix'])+chipnames._number(m['digits'])
        if code in chipnames.XRING:
            add(m.start(),m['family'],code=code)
    for m in SUFFIX.finditer(text):
        stem=_before(text,m.start())
        if m[0] in ('芯片','处理器') and stem.endswith(('自研','研发','芯片','设计','手机','自制','自家')):
            continue
        if stem.endswith(('小米','英特尔','英伟达','澎湃','玄戒','华为','苹果','高通','联发科','瑞昱')):
            continue
        add(m.start()-len(stem),stem,m[0])
    for m in CUE.finditer(text):
        add(m.start(1),m[1],explicit=True)
    for m in POST.finditer(text):
        stem=_before(text,m.start())
        add(m.start()-len(stem),stem,explicit=True)
    # A changing local hypothesis supplies evidence even if no category
    # occurs in the dictionary. Never send the earlier hypothesis.
    begin=0
    for match in TERM_BOUNDARY.finditer(text+'。'):
        phrase=text[begin:match.start()].strip()
        if 4<=len(phrase)<=9 and (alternatives or BARE_TOPIC.match(phrase)):
            add(text.find(phrase,begin),phrase)
        begin=match.end()
    return tuple(items)

def prepare_https():
    """Load the local trust store once. No socket, DNS, or query at warm-up."""
    global _context
    with _context_lock:
        if _context is None:
            context=ssl.create_default_context()
            context.set_alpn_protocols(['http/1.1'])
            if context.post_handshake_auth is not None:
                context.post_handshake_auth=True
            _context=context
        return _context


class _Connections:
    """Short-lived HTTPS connections owned by one opt-in lookup session.

    No preconnect, automatic retries, or extra requests. The same fixed
    host can reuse a fully drained connection until the next idle sweep.
    """
    def __init__(self):
        self.lock = threading.Lock()
        self.idle = {}
        self.sweep = None
        self.closed = False

    def take(self, host):
        with self.lock:
            if self.closed:
                raise OSError('Lookup closed')
            while self.idle.get(host):
                conn = self.idle[host].pop()
                try:
                    sock = conn.sock
                    # Discard EOF, idle data, or a socket closed by the peer.
                    if sock and not sock.pending() and not select.select([sock], [], [], 0)[0]:
                        return conn
                except (OSError, ValueError):
                    pass
                conn.close()
        return http.client.HTTPSConnection(host, timeout=.78, context=prepare_https())

    def keep(self, host, conn):
        with self.lock:
            if self.closed or len(self.idle.get(host, ())) >= MAX_TERMS:
                return False
            if self.sweep is None:
                # Reuse an already approved public lookup connection for
                # nearby dictations. One fixed window per pool, no extension
                # on a hit, keepalive traffic or speculative connection.
                timer = threading.Timer(45, self.expire)
                timer.daemon = True
                try:
                    timer.start()
                except RuntimeError:
                    return False
                self.sweep = timer
            self.idle.setdefault(host, []).append(conn)
            return True

    def expire(self, closing=False):
        with self.lock:
            if closing:
                self.closed = True
                if self.sweep:
                    self.sweep.cancel()
            idle, self.idle, self.sweep = self.idle, {}, None
        for group in idle.values():
            for conn in group:
                conn.close()


def search(provider, query, *, connections=None):
    """Ask only for suggestions, not page bodies. Never follow returned URLs."""
    if not QUERY.fullmatch(query) and not modelcodes.PUBLIC.fullmatch(query):
        return ()
    if provider=='baidu':
        host='www.baidu.com'
        path='/sugrec?'+urlencode(dict(prod='pc',wd=query,ie='utf-8'))
    elif provider=='bing':
        host='cn.bing.com'
        path='/osjson.aspx?'+urlencode(dict(query=query,market='zh-CN'))
    else:
        return ()
    conn=(connections.take(host) if connections else
          http.client.HTTPSConnection(host,timeout=.78,context=prepare_https()))
    try:
        conn.request('GET',path,headers={'Accept':'application/json','Accept-Encoding':'identity',
                'Accept-Language':'zh-CN','User-Agent':'MORAI-Voice/3.0 (public terminology checks)'})
        response=conn.getresponse()
        if (response.status!=200 or response.getheader('Content-Encoding','identity')!='identity'
                or response.headers.get_content_type() not in ('application/json','text/plain')):
            return ()
        buf=response.read(LIMIT+1)
        if not buf or len(buf)>LIMIT:
            return ()
        if connections and (not response.isclosed() or response.length not in (0,None)):
            return ()
        doc=json.loads(buf.decode('utf-8'))
        if provider=='baidu':
            if not isinstance(doc,dict) or not isinstance(doc.get('g'),list):
                return ()
            rows=[v.get('q') for v in doc['g'][:10] if isinstance(v,dict) and v.get('type')=='sug']
        else:
            if not isinstance(doc,list) or len(doc)<2 or not isinstance(doc[1],list):
                return ()
            rows=doc[1][:10]
        answers=tuple(x for x in rows if isinstance(x,str) and 1<len(x)<=100)
        if (connections and answers and not response.will_close and conn.sock is not None
                and connections.keep(host,conn)):
            conn=None
        return answers
    finally:
        if conn is not None:
            conn.close()


def query_for(item,lexicon):
    # Prefer the lexicon's first (usual) reading. Other pronunciations are not
    # a reason to expand access to the words surrounding this span.
    basis=item.heard or item.word
    syllables=[lexicon.primary.get(ch,'') for ch in basis]
    if item.heard:
        for i,(a,b) in enumerate(zip(item.word,basis)):
            sound=lexicon.primary.get(a,'')
            if a!=b and sound in lexicon.phones.get(b,()):
                syllables[i]=sound
    if not all(syllables):
        return ''
    query=('小米' if item.code else '')+''.join(syllables)+(item.code or item.suffix)
    return query if QUERY.fullmatch(query) else ''


def safe_change(item,span,lexicon):
    word=item.heard or item.word
    if len(span)!=len(word):
        return False
    diff=[(a,b) for a,b in zip(word,span) if a!=b]
    if not diff:
        return True
    if len(diff)>2 or (len(diff)==2 and (len(word)<3 or not (item.heard or item.suffix in PUBLIC_SITE))):
        return False
    for a,b in diff:
        if b in FROZEN or not lexicon.same_sound(a,b) or lexicon.primary.get(a)!=lexicon.primary.get(b):
            return False
        if a in FROZEN and not (
                (word=='图零' and span=='图灵' and item.suffix=='测试') or
                (word.endswith('来') and span.endswith('莱') and len(word)>=3 and item.suffix in ACADEMIC)):
            return False
    return True


def nominate(item, answers, lexicon):
    """A suggestion may vote for a homophone, never contribute extra text."""
    word=item.word
    n=len(word)
    scores=Counter()
    counts=Counter()
    top=''
    for i,answer in enumerate(dict.fromkeys(answers)):
        if not isinstance(answer,str) or len(answer)>100:
            continue
        answer=re.sub(r'[ \t\u3000]','',answer)
        if re.search(r'[^\u4e00-\u9fffA-Za-z0-9，。？、,.?（）()\-]',answer):
            continue
        options=set()
        for start in range(len(answer)-n+1):
            span=answer[start:start+n]
            if not HAN.fullmatch(span):
                continue
            after=answer[start+n:]
            if item.suffix and not after.startswith(item.suffix):
                continue
            if item.code and not re.match(re.escape(item.code)+r'(?![a-zA-Z0-9])',after,re.I):
                continue
            if item.code and span!='玄戒' and span!=word:
                continue
            if not safe_change(item,span,lexicon):
                continue
            options.add(span)
        if len(options)==1:
            choice=next(iter(options))
            scores[choice]+=max(1,6-i)+(3 if answer==choice+item.suffix else 0)
            counts[choice]+=1
            if i==0 and answer.startswith(choice+item.suffix):
                top=choice
    winners=scores.most_common(2)
    if not winners or winners[0][1]<5:
        return ''
    if len(winners)>1 and winners[0][1]<winners[1][1]+3:
        return ''
    best=winners[0][0]
    if best!=word and not item.code:
        if counts[word]>=2:
            return ''  # Retain an attested alternative spelling.
        if (item.heard or sum(a!=b for a,b in zip(word,best))>=2) and (best!=top or counts[best]<3):
            return ''
    return best


class TermLookup:
    """Per-process memory cache. Only term candidates, never full transcripts."""
    def __init__(self, lexicon, fetch=None, budget=BUDGET):
        self.lexicon=lexicon
        self.connections=_Connections() if fetch is None else None
        self.fetch=fetch if fetch is not None else self._search
        self.budget=budget
        self.pool=futures.ThreadPoolExecutor(max_workers=2*MAX_TERMS,thread_name_prefix='term-lookup')
        self.slots=threading.BoundedSemaphore(2*MAX_TERMS)
        self.cache=OrderedDict()
        self.model_request=None

    def _search(self,provider,query):
        return search(provider,query,connections=self.connections)

    def close(self):
        if self.connections:
            self.connections.expire(closing=True)
        self.pool.shutdown(wait=False,cancel_futures=True)
        self.model_request=None
        self.cache.clear()

    def known(self,item):
        key=(item.word,'',query_for(item,self.lexicon))
        hit=self.cache.get(key)
        return bool(hit and hit[0]>time.perf_counter() and hit[1])

    def _vote(self,item,provider,query):
        try:
            if isinstance(item,modelcodes.Model):
                vote=modelcodes.vote(item,query,self.fetch(provider,query),categories=True)
                return time.perf_counter(),vote
            return nominate(item,self.fetch(provider,query),self.lexicon)
        except (OSError,ValueError,TypeError,KeyError,RecursionError,http.client.HTTPException):
            return ''

    def _submit(self,item,provider,query):
        if not self.slots.acquire(blocking=False):
            return None
        try:
            pending=self.pool.submit(self._vote,item,provider,query)
        except RuntimeError:
            self.slots.release()
            return None
        pending.add_done_callback(lambda _:self.slots.release())
        return pending

    def _remember(self,key,approved,expires=None):
        if expires is None:
            expires=time.perf_counter()+(APPROVED_TTL if approved else 45)
        self.cache[key]=(expires,approved)
        self.cache.move_to_end(key)
        while len(self.cache)>256:
            self.cache.popitem(last=False)

    def _public_spelling(self,item,start):
        # Two different drafts can lead to the very same public spelling.
        # Only reuse its two positive votes. Never transfer the control,
        # the acoustic decision, or a web suggestion from another query.
        for key,(expires,votes) in reversed(self.cache.items()):
            if (len(key)!=4 or key[:2]!=('model',item.brand)
                    or key[3]!=item.queries[1] or expires<=start+COLD_LIMIT):
                continue
            if modelcodes.for_topic(votes,item.topic)!=2:
                continue
            ready=[]
            for vote in votes[2:]:
                future=futures.Future()
                future.set_result((expires-APPROVED_TTL,vote))
                ready.append(future)
            return ready
        return ()

    def _collect_model(self,wait=False,strict=False,topic='',warming=None):
        # Only the utterance thread writes the cache. The last four futures
        # contain public votes and arrival times, never a recording or text.
        if self.model_request is None:
            return 0
        key,deadline,jobs=self.model_request
        # Only the originating cold turn can use time that the editor
        # would otherwise have blocked. Stop as soon as it is ready.
        # Never extend a pending request, its TTL or a custom budget.
        overlap = wait and warming is not None and self.budget == BUDGET
        limit = deadline + (COLD_LIMIT - BUDGET) if overlap else deadline
        if wait:
            # A single opposing result can rule out a correction. Do not
            # make the speaker wait for the slowest provider in that case.
            # Keep the pending votes for the next turn: another recording
            # may supply two complete reads and require less web evidence.
            pending={f for f in jobs if not f.done()}
            while pending:
                if overlap and warming.done():
                    overlap, limit = False, deadline
                remaining=limit-time.perf_counter()
                if remaining<=0:
                    break
                for index,job in enumerate(jobs):
                    if not job.done():
                        continue
                    reply=None if job.cancelled() else job.result()
                    if not reply or reply[0]>limit or not reply[1]:
                        return 0
                    count,contexts=reply[1]
                    if index<2:
                        if count:
                            return 0
                    elif not count or (strict and (topic not in contexts or count<2)):
                        return 0
                watch = pending | {warming} if overlap else pending
                _,pending=futures.wait(watch,timeout=remaining,return_when=futures.FIRST_COMPLETED)
                pending.discard(warming)
        if overlap and warming.done():
            limit = deadline
        if not all(f.done() for f in jobs):
            if time.perf_counter()>=deadline:
                self.model_request=None
                for f in jobs:
                    f.cancel()
            return 0
        self.model_request=None
        replies=[f.result() for f in jobs if not f.cancelled()]
        if len(replies)!=4 or not all(r and r[0]<=limit and r[1] for r in replies):
            return 0
        votes=tuple(vote for _,vote in replies)
        strength=modelcodes.for_topic(votes,topic)
        # Waiting for another utterance must never extend a result's TTL.
        expires=deadline-self.budget+(APPROVED_TTL if strength else 45)
        # Pin any reused votes to the lifetime of their source entry.
        expires=min(expires,min(t for t,_ in replies)+APPROVED_TTL)
        if expires<=time.perf_counter():
            return 0
        self._remember(key,votes,expires)
        return strength

    def resolve_model(self,text,item,replay,terms=(),*,warming=None):
        """Compare both bounded spellings during local replay, within one deadline.

        Store only web support. Even a cache hit has to pass the *current*
        audio check before a letter can become a digit.
        """
        start=time.perf_counter()
        stats=dict(searched=0,cached=0,corrected=0,unconfirmed=0)
        if not eligible(text,terms) or modelcodes.suspect(text,terms)!=item or not item:
            return text,stats
        # Identical query pairs share counts and supported categories only.
        # Both the product context and the audio are checked on every use.
        key=('model',item.brand,*item.queries)
        self._collect_model()
        hit=self.cache.get(key)
        strength=evidence=0
        if modelcodes.GLIDE.fullmatch(item.original):
            # Common all-letter acronyms must not initiate a web query.
            # Two matching numeric reads are still only weak evidence.
            evidence=replay()
            elapsed=time.perf_counter()-start
            if evidence!=1 or elapsed>=self.budget:
                stats['ms']=round(elapsed*1000)
                return text,stats
        if hit and hit[0]>start:
            self.cache.move_to_end(key)
            stats['cached']=2
            strength=modelcodes.for_topic(hit[1],item.topic)
        elif self.model_request and self.model_request[0]==key:
            stats['cached']=2
        else:
            jobs=[]
            previous=self._public_spelling(item,start)
            for index,query in enumerate(item.queries):
                if index and previous:
                    jobs.extend(previous)
                    stats['cached']=1
                    continue
                pair=[self._submit(item,p,query) for p in PROVIDERS]
                jobs.extend(pair)
                stats['searched']+=int(any(pair))
            if all(jobs):
                self.model_request=key,start+self.budget,jobs
            else:
                for job in jobs:
                    if job:
                        job.cancel()
        if strength:
            evidence=evidence or replay()
        elif self.model_request and self.model_request[0]==key:
            evidence=evidence or replay()
            strength=self._collect_model(wait=bool(evidence),strict=evidence==1,topic=item.topic,
                                         warming=warming if stats['searched']==2 else None)
        fixed=text
        if (evidence==2 and strength) or (evidence==1 and strength==2):
            candidate=item.substitute(text)
            if all(candidate.count(t)==text.count(t) for t in terms):
                fixed=candidate
        stats['corrected']=int(fixed!=text)
        stats['unconfirmed']=0 if fixed!=text else stats['searched']+stats['cached']
        stats['ms']=round((time.perf_counter()-start)*1000)
        return fixed,stats

    def resolve(self,text,terms=(),alternatives=(),views=()):
        start=time.perf_counter()
        stats=dict(searched=0,cached=0,corrected=0,unconfirmed=0)
        work={}
        changes=[]
        spans=candidates(text,self.lexicon,terms,alternatives,views)
        for item in spans:
            query=query_for(item,self.lexicon)
            if not query:
                continue
            key=(item.word,item.heard,query)
            if key in work:
                continue
            saved=self.cache.get(key)
            if saved and saved[0]>start:
                self.cache.move_to_end(key)
                stats['cached']+=1
                work[key]=(item,(),saved[1])
                continue
            jobs=tuple(self._submit(item,p,query) for p in PROVIDERS)
            if any(jobs):
                stats['searched']+=1
            work[key]=(item,jobs,'')
        active=[f for _,jobs,_ in work.values() for f in jobs if f]
        if active:
            futures.wait(active,timeout=max(0,start+self.budget-time.perf_counter()))
        for key,(item,jobs,approved) in work.items():
            if jobs:
                votes=[f.result() if f and f.done() and not f.cancelled() else '' for f in jobs]
                for f in jobs:
                    if f and not f.done():
                        f.cancel()
                approved=votes[0] if all(votes) and len(set(votes))==1 else ''
                self._remember(key,approved)
            if not approved:
                stats['unconfirmed']+=1
            elif approved!=item.word and not any(t in approved for t in terms):
                changes.extend((s,approved) for s in spans if (s.word,s.suffix,s.code,s.heard)==
                               (item.word,item.suffix,item.code,item.heard))
        fixed=text
        for item,choice in sorted(changes,key=lambda row:-row[0].start):
            end=item.start+len(item.word)
            if fixed[item.start:end]!=item.word:
                continue
            fixed=fixed[:item.start]+choice+fixed[end:]
            stats['corrected']+=1
        if any(fixed.count(t)!=text.count(t) for t in terms):
            fixed=text
            stats['corrected']=0
        # Bind the selected spelling during local editing, including the
        # original when suggestions disagree. Never replace an entire clause.
        anchors=[fixed[item.start:item.start+len(item.word)]+item.suffix for item in spans
                 if not item.code and (item.word,item.heard,query_for(item,self.lexicon)) in work]
        stats['ms']=round((time.perf_counter()-start)*1000)
        return fixed,tuple(dict.fromkeys(anchors)),stats
