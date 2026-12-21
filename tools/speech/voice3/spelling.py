"""A small pronunciation index and one-character postcondition for ASR proofreading.

The lexicon can nominate a span, never the replacement. A local model must
independently propose the same word in context. The dictionary contains no
paired replacements, prompts, recordings, or benchmark text.
"""
import gzip
import hashlib
import json
import re
from pathlib import Path
from notation import compact

INDEX_SHA='3406ce04c3e3843b2f2ed654df82af6b4ce9caf3eaf7bbb032dd7bcfb56f320d'
HAN=re.compile('[一-鿿]+')
SKIP=re.compile(r'订错|定错|不确定|没把握|故意|撤销|保留|抄写|错别字|原句|同音|故意|本来就|读音|原字|记作|写成|听成|取名|专名|'
                r'名叫|别名|姓氏|名字|笔名|书名|音译|叫作|叫做|就叫|昵称|姓[一-鿿]|地名|网名|编号|地址|招牌|商标|门头|注册|牌子|品牌|店名|标签|歌词|组合|店叫|路叫|写的是|同一个人|'
                r'谐音|拼写|笔画|标题|账号|签名|注音|录入|拼音|权限|[《》“”‘’<>@_#=/]|(?:^|\s)[a-zA-Z0-9]')
CRITICAL=set('零一二三四五六七八九十两几万百千亿半上下左右东西南北首末年时月周日天早晚中午星期后前'
             '只不没无未否别禁勿谁他她它我你您咱们吗吧啊呢嘛的地得了着过还而或再在都也哎唉呃请转发已要且如果'
             '才但用是把能会将给向由和与改换开关或曾想听说确认同意允许必须应该可能名字增删加减')
FROZEN=re.compile(r'(?:小|老|阿)[一-鿿]|[一-鿿](?:先生|女士|老师|经理|主任|同学|师傅|医生|校长|总监)'
                  r'|[一-鿿]{2,4}(?:街道|路|桥|大道|街|胡同|新区|集团|部门|股份|公司|学校|医院|银行|市|县|省)')
SHORT_PROMPT="""你是一个中文查错工具，请找出语音识别稿中的同音字错误。每句可能有一处形近或同音的汉字错别字。请结合上下文判断用词，特别注意前后同一个词但字不同的情况。保留数字、专名、标点与句子其余部分。返回修正后的完整原句，不需要任何解释或其他内容。没有错字就直接原样输出。"""


class Lexicon:
    def __init__(self,root):
        path=Path(__file__).resolve().parent/'asr/readings.gz'
        if not path.exists():
            path=Path(root)/'morai-polish-20/model/readings.gz'
        payload=path.read_bytes()
        if hashlib.sha256(payload).hexdigest()!=INDEX_SHA:
            raise ValueError('词表校验失败')
        db=json.loads(gzip.decompress(payload))
        self.words=db['words']
        self.primary={c:v.partition(',')[0] for c,v in db['phones'].items()}
        self.phones={x:frozenset(v.split(',')) for x,v in db['phones'].items()}

    def same_sound(self,a,b):
        return not self.phones.get(a,frozenset()).isdisjoint(self.phones.get(b,()))

    def inspectable(self,text,terms=()):
        return 6<=len(text)<=65 and not SKIP.search(text) and not any(word in text for word in terms)

    def changes(self,source,answer,terms=(),*,repeats=None):
        """Extract a single same-sounding character; never copy a sentence."""
        if not self.inspectable(source,terms):
            return source
        a,b=compact(source),compact(answer)
        if len(a)!=len(b) or any(t in answer and t not in source for t in terms):return source
        diff=[i for i,(x,y) in enumerate(zip(a,b)) if x!=y]
        if len(diff)!=1:return source
        i=diff[0]
        x,y=a[i],b[i]
        if not HAN.fullmatch(x+y) or not self.same_sound(x,y):return source
        if x in CRITICAL or y in CRITICAL:
            # Some common verbs double as components of longer nouns.
            # Restrict any ambiguity to a repeated token attested in full.
            if ({x,y}&CRITICAL)-set('发同由中天先应期'):return source
        pos=next((k for k,c in enumerate(source) if c==x and len(compact(source[:k]))==i),None)
        if pos is None or any(m.start()<=pos<m.end() for m in FROZEN.finditer(source)):return source
        changed=source[:pos]+y+source[pos+1:]
        if compact(changed)!=b:return source
        if any(t in changed and t not in source for t in terms):return source
        orig=best=repeat=0
        for lo in range(max(0,pos-4),pos+1):
            for hi in range(max(lo+2,pos+1),min(len(source),lo+5)+1):
                old,new=source[lo:hi],changed[lo:hi]
                if not HAN.fullmatch(old):continue
                if old in self.words:orig=max(orig,self.words[old]+len(old)*2)
                if new in self.words:best=max(best,self.words[new]+len(new)*2)
                if new in source:repeat=max(repeat,len(new))
        if repeat<2 and (orig>=max(7,best-1)
                         or ((x in CRITICAL or y in CRITICAL) and (best<9 or orig))):
            return source
        if repeats is not None and (pos,y) not in repeats:return source
        if source.count(x)>1 and orig and repeat<2 and best<=orig:return source
        return changed

    def repeated_terms(self,text):
        """Speech proofreading requires an independently present, correctly
        spelled phrase. Never ask the model to invent a name or a word.
        Both windows must be disjoint. A known original word vetoes the edit.
        """
        tokens={}
        for m in HAN.finditer(text):
            for n in (3,4,5):
                for lo in range(m.start(),m.end()-n+1):
                    w=text[lo:lo+n]
                    for j,c in enumerate(w):
                        if c in CRITICAL or c not in self.phones:continue
                        tokens.setdefault((w[:j],w[j+1:]),[]).append((lo,j,c,w))
        result=set()
        for group in tokens.values():
            if len(group)<2:continue
            for lo,j,c,word in group:
                pos=lo+j
                if word in self.words or any(m.start()<=pos<m.end() for m in FROZEN.finditer(text)):continue
                strength=max((self.words.get(text[a:b],0) for a in range(max(0,pos-4),pos+1)
                              for b in range(max(pos+1,a+2),min(a+5,len(text))+1)),default=0)
                if strength>=4:continue
                for at,_,y,observed in group:
                    if (c!=y and abs(at-lo)>=len(word) and self.same_sound(c,y) and
                            any(observed[a:b] in self.words for a in range(j+1)
                                for b in range(max(a+2,j+1),len(word)+1))):
                        result.add((pos,y))
        return result
