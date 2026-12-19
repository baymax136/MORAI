"""Local 1.9 editor. Every reference window belongs to one explicit request."""
from pathlib import Path
import re,sys,threading
from contextvars import ContextVar

_ACTIVE=ContextVar('local_span_scores',default=None)

HERE=Path(__file__).resolve().parent
MODEL=HERE/'model' if (HERE/'model/generator.json').is_file() else HERE
if HERE!=MODEL:
    sys.path[:0]=[str(HERE),str(MODEL)]
from delivery18 import Editor as Previous
from phonetic13 import clean
from recovery17 import changed_region
from weights19 import Heads
from spans19 import inputs
import refer19
import lexical19
import distance19
import ordinal19
import relations19
import replay19

# Expanding a counted role can change an already valid abbreviated identity.
ROLE=re.compile(r'(?:名|位|批|届|类|群|招收|录取|招聘)[一-鿿]{1,5}$')
SUFFIX=re.compile('生|工|员|师|长|队|组|校|厂|所|会|馆|院|局|科|部|处|室|站|社|团')
LITERAL=re.compile('原话|逐字|照抄|照录|照读|照写|原封|按原文|如实记录|一字不[动改差]|只做记录|完全照着|保持原样|不要润色|不要改写|别替我改|不做修改')
VERSIONS=re.compile(r'名字|姓氏|同音|拼音|昵称|字面|原字(?:是|不|要|照|保|别|写|[，。,:：])|谐音|叫做|名叫|同名|同姓|写作|称为|读作|署名|别名|代号|'
                    r'(.)(?:字的|的)\1(?:字|[，,。；;]|$)|叫.{1,8}[，。,.；;].{0,12}叫|隔壁.{0,8}叫|两个.{0,4}(?:读音|名字)')
PLACE=re.compile('路|街|巷|胡同|苑|庄|市(?!场)|县|地铁站|机场|公园|小区|家园|大厦|广场|商铺|商场|新区|镇|村|新城|花园|小区|公寓|'
                 '局|集团|学院|学校|公司|医院|研究所|大学|出版社|大队|中学|科技园|酒店|门店|记者.{2,4}摄')
CONTRAST=re.compile(r'他俩不是|她俩不是|并非同一|不是一个人|不是一回事|不要弄混|别.{0,3}(?:拿错|搞反|混淆|弄混|弄错)|不是同一|不一样|分开记|别替我|保持不变|'
                    r'别合并|别统一|一个是.{2,22}一个是|前者|后者|区别|对照|分别|前后两|两种(?:写法|叫法|说法|名字)|各自|对比|保留|'
                    r'别记错|不要[改删]|不要.{0,8}等一?下|别.{0,6}换成|只有.{0,20}不要|还没(?:想好|定|决定)|'
                    r'假如.{0,15}否则|只限|先说.{0,16}再说|(?:我的|我[这那](?:份|个|杯|组|件|台|张)).{0,12}(?:她|他|你)的|比较一下|好比较')
DISTINCT=re.compile(r'(?:招牌|门店|账号|落款|名字|店名|校名|人名|地名|路名|别称|字样|站名|名片)(?:写着|是|叫|为)|'
                    r'(?:叫|名为|开了|写着|有个|有家|一个是|一家是|一边是).{1,17}(?:还?有一[个家座]|也?叫|名为|另[一有]|另一边)|'
                    r'(?:东边|左边|南边|路东|路南|城南|城东|北边).{1,19}(?:西边|右边|北边|路西|路北|城北|城西|南边)|'
                    r'(?:并排|挨着|相邻|对面还有|还有一家|还有一处|两处都|两家都|不要弄错|各写|别弄混|分开写|两个都要)')
MEASURES=re.compile(r'[零〇一二三四五六七八九十百千万亿两半0-9]+(?:瓶|张|包|件|支|条|份|斤|克|层|年|月|日|号|时|点|岁|元|米|勺|杯|箱|罐|个|位|站|间|组|台|只|把|页)')
# Moving a pause near a withdrawal may change the scope of a condition.
REVISION_PAUSE=re.compile(r'(?:不是|不对|等下|等等|我没(?:有)?(?:表达|说|讲)清楚|应该说|我说错了|我说反了|我收回|准确地说|这句不要)')
HARD=re.compile('[。！？；，,.!?;\n]')


SCOPE_BREAK=re.compile(r'换个话题|另起|再换个?|这是另|另一(?:家|个|项|套|种|组|款|处|位|间|台|条|份)|'
                       r'再看别的|新的话题|与.{0,20}无关|说到别的|接下来(?:是|说)别的|另外一家|'
                       r'简称|缩写|短称|别名|缩略|不要合并|保留原字|两(?:件|家|个|种|款)不同|'
                       r'(?:平时|一般|平常|习惯|通常|直接|就|以后).{0,5}(?:叫它|叫作|叫成|称为|称作|管.{1,4}叫)|'
                       r'(?:管|把)(?:这[个家套种台些间]?|它|那个|那家).{0,4}(?:叫|称)|'
                       r'(?:不想|不必|不用|懒得|省得|别|不要).{0,4}(?:念|说|读|叫|写).{0,4}(?:长|全|完整|全名|全称)|'
                       r'(?:说|读|念|记|抄|听)错了|(?:后面|下面|接下来|以下).{0,6}(?:别的|另[一有]|另外|其他|无关)|'
                       r'(?:旁边|隔壁|对面).{0,5}(?:还有|另有|那家)')


def term_change(text,result,terms):
    """Keep occurrences, order and overlapping spellings, including literal symbols."""
    if not terms or result==text:
        return False
    if not isinstance(terms,(tuple,list)) or not all(isinstance(t,str) and t for t in terms):
        raise TypeError('Expected non-empty term strings')
    def evidence(s):
        seen=[]
        for t in set(terms):
            i=s.find(t)
            while i!=-1:
                seen.append((i,t))
                i=s.find(t,i+1)
        return sorted(seen)
    old,new=evidence(text),evidence(result)
    if [z for _,z in old]!=[z for _,z in new]:
        return True
    if old:
        # Insertions touching a protected word can turn an abbreviation into
        # a different name even though the original letters are still present.
        from difflib import SequenceMatcher
        edges={j for i,t in old for j in (i,i+len(t))}
        for kind,i,j,a,b in SequenceMatcher(None,text,result,autojunk=False).get_opcodes():
            if kind=='insert' and i in edges and re.search('[一-鿿A-Za-z0-9]',result[a:b]):
                return True
    return False


def excerpts(text,context):
    """At most four local windows. Only the current turn can be written to."""
    lead=context.rstrip()[-160:]
    if lead and not HARD.search(lead[-1]):
        lead+='。'
    full=lead+text
    start=len(lead)
    if len(full)<=94:
        yield full,start,0
        return
    seen=set()
    candidates=[]
    # First let the tail of the previous turn disambiguate the new one.
    if start:
        candidates.append(max(0,start-51))
    candidates.append(start)
    for m in HARD.finditer(text):
        at=m.end()+start
        if at>candidates[-1]+60:
            candidates.append(at-40)
    candidates.append(len(full)-94)
    for off in candidates:
        left=min(max(0,off),len(full)-94)
        if left>0 and not HARD.search(full[left-1]):
            pos=HARD.search(full,left,left+15)
            if pos and pos.end()<(start if left<start else left+15):
                left=pos.end()
        if left in seen:
            continue
        seen.add(left)
        window=full[left:left+94]
        yield window,max(0,start-left),max(0,left-start)
        if len(seen)>=4:
            break


NEW_SITE=re.compile(r'(?:旁边|隔壁|对面|附近|街角|那边).{0,5}(?:新开|新建|新来)|'
                    r'(?:新开|新建|新来)(?:了)?一[家个座间所台]')
PEER=re.compile(r'(?:还有|加上|外加|连同|也有|也包括|另有|以及)([一-鿿]{2,13})[，。、；,.;!?！？]')


def separate_mentions(text,context):
    """An explicitly enumerated second term must remain available on its own.

    This also handles a short form repeated again in the same message before
    the inherited editor can replace both instances from one long name.
    """
    joint=context+'。'+text if context else text
    # A new venue can itself be the only antecedent. Split scope only
    # when a subject was already introduced in a preceding clause.
    for m in NEW_SITE.finditer(joint):
        if any(len(k)>=5 for k in HARD.split(joint[:m.start()])[:-1]):
            return True
    for m in PEER.finditer(joint):
        term=m[1]
        if term in joint[m.end():] and len(joint[:m.start()])>=len(term)+2:
            return True
    return False


def multiple(text,context):
    source=context+'。'+text if context else text
    return bool(VERSIONS.search(source) or CONTRAST.search(source) or DISTINCT.search(source)
                or context and (LITERAL.search(context) or refer19.SPEAKER.search(context)))


def competing(text,value,context):
    """Keep a spelling which is itself attested in the explicit earlier turn."""
    if not context or text==value:
        return False
    x,y,z=clean(text),clean(value),clean(context)
    if x==y:
        return False
    regions=([(i,i+1,i+1) for i,(a,b) in enumerate(zip(x,y)) if a!=b]
             if len(x)==len(y) else [changed_region(x,y)])
    for i,j,k in regions:
        for left in range(max(i-4,0),i+1):
            for right in range(min(len(x)-j,4)+1):
                a=x[left:j+right]
                b=y[left:k+right]
                if min(len(a),len(b))<2 or a not in z or b not in z:
                    continue
                if len(a)==len(b) or z.count(a)>z.count(b)*b.count(a):
                    return True
    return False


def permit_identity(text,value):
    x,y=clean(text),clean(value)
    if len(y)>len(x):
        a,b,c=changed_region(x,y)
        if a==b and c-a<=2 and SUFFIX.match(x[a:]) and ROLE.search(x[:a]):
            return False
    return True


class Editor(Previous):
    edition='1.9'

    def __init__(self,folder=MODEL,threads=4,backend='auto',*,faithful=True):
        super().__init__(folder,threads,backend,faithful=faithful)
        self.heads=Heads(self.folder,self.config)
        import jointvoice19
        self.voicing=jointvoice19.read(self.folder,self.config)
        from precompute19 import setup
        self.precomputed=setup(self)
        replay19.setup(self)
        self._check_lock=threading.RLock()
        self._listener=None
        self._separation=None
        self._missing=None

    def score(self,task,text):
        if task not in self.heads.text or not 1<=len(text)<=94:
            raise ValueError('Invalid span request')
        cache=_ACTIVE.get()
        if cache is not None and cache[0] is self:
            encoded,scores=cache[1],cache[2]
            if (task,text) in scores:
                return scores[task,text]
        else:
            encoded,scores={},{}
        if text not in encoded:
            model=self.semantic.load()
            _,layers=model.hidden([model.encode(text)])
            if len(encoded)>=6:
                encoded.clear()
                scores.clear()
            encoded[text]=([v[0] for v in layers],*inputs(text,self.index))
        out=self.heads.text[task](*encoded[text])
        scores[task,text]=out
        return out

    def acoustic(self,models,pcm):
        from audio19 import Listener
        path=Path(models).resolve(strict=True)
        with self._check_lock:
            if self._listener is None or self._listener.models!=path:
                self._listener=Listener(self,path)
            return self._listener(pcm)

    def shifted(self,models,clips):
        from audio19 import Listener
        path=Path(models).resolve(strict=True)
        with self._check_lock:
            if self._listener is None or self._listener.models!=path:
                self._listener=Listener(self,path)
            return self._listener.batch(clips)

    def missing(self,track,text):
        if self.heads.absence is None:
            return
        import torch
        from focus19 import Detector
        with self._check_lock:
            if self._missing is None:
                device='cuda' if torch.cuda.is_available() else 'cpu'
                self._missing=Detector(self.heads.absence,device)
            return self._missing(track,text)

    def separate(self,pcm,sharpness=1.):
        """Anonymous local masks. No speaker tracking or persistence across requests."""
        import torch
        from isolate19 import Signals
        if self.heads.separate is None:
            raise ValueError('Missing separation head')
        with self._check_lock:
            if self._separation is None:
                device='cuda' if torch.cuda.is_available() else 'cpu'
                self._separation=Signals(self.heads.separate,device)
            return list(self._separation.render(pcm,sharpness))

    def fragment(self,models,sets,joined,heard,phrase,p):
        from compression19 import attribution
        return self._listen(models,lambda tap:attribution(tap,sets,joined,heard,phrase,p))

    def attribution(self,models,pcm,x,y,start,end,*,phases=False,neutral=None,extended=False):
        from relisten19 import compare,contrast
        def run(tap):
            if phases:
                return contrast(tap.scorer,tap.extract,pcm,x,y,start,end,neutral or x,extended=extended)
            return compare(tap.scorer,tap.extract,pcm,x,y,start,end)
        return self._listen(models,run)

    def _listen(self,models,operation):
        from relisten19 import Likelihood
        from audio19 import Listener
        import torch
        path=Path(models).resolve(strict=True)
        with self._check_lock:
            if self._listener is None or self._listener.models!=path:
                self._listener=Listener(self,path)
            tap=self._listener
            # Keep the ordinary low-memory recognition path available even
            # when another application is using most of the device.
            try:
                if not hasattr(tap,'scorer'):
                    free=torch.cuda.mem_get_info()[0]+torch.cuda.memory_reserved()-torch.cuda.memory_allocated()
                    if free<6000*1024**2:
                        return
                    tap.scorer=Likelihood(path)
                return operation(tap)
            except torch.cuda.OutOfMemoryError:
                # Refuse the speculative change. Leave the draft playable.
                if hasattr(tap,'scorer'):
                    del tap.scorer
                torch.cuda.empty_cache()
                return

    def margin(self,models,pcm,options):
        """Compare one restoration to shorter, confusable utterances on the same wave."""
        import torch
        path=Path(models).resolve(strict=True)
        with self._check_lock:
            tap=self._listener
            if (not tap or tap.models!=path or not hasattr(tap,'scorer') or
                    not 2<=len(options)<=12 or not all(1<=len(t)<=96 for t in options)
                    or any(len(tap.scorer.tokenizer.encode(t))>175 for t in options)):
                return
            try:
                frames=tap.extract(pcm)
                scores=tap.scorer.evaluate([frames]*len(options),options)
                return scores[0]-max(scores[1:])
            except torch.cuda.OutOfMemoryError:
                del tap.scorer
                torch.cuda.empty_cache()
                return

    def ambiguous(self,x,y):
        # Both sides are well-attested whole words. A repeated list frame
        # weakens the local language-model evidence for a change of sense.
        if len(x)!=len(y) or x==y:
            return False
        if not re.search(r'(一些|一些些|有些|那些|还有|这样的|一种|这类|关于|有关|我觉得|比如).{0,16}\1',x):
            return False
        for i,(a,b) in enumerate(zip(x,y)):
            if a==b or self.index.distance(a,b)!=0:
                continue
            for left in range(max(0,i-2),i+1):
                for right in range(max(left+2,i+1),min(len(x),left+4)+1):
                    if min(self.index.words.get(x[left:right],0),self.index.words.get(y[left:right],0))>=7:
                        return True
        return False

    def keep_entity(self,text,proposed):
        """Apply the same name veto to history, local and inherited spellings."""
        x,y=clean(text),clean(proposed)
        return len(x)==len(y) and any(
            a!=b and PLACE.search(x[max(0,i-2):i+6]) and self.index.distance(a,b)==0 and
            lexical19.located(x,y,i,PLACE) for i,(a,b) in enumerate(zip(x,y)))

    def reference(self,text,context):
        if len(text)>480 or len(text)<2 or multiple(text,context) or refer19.blocked(text):
            return
        choices={}
        for window,start,off in excerpts(text,context):
            if not refer19.possible(window):
                continue
            patch=refer19.propose(window,self.score('context',window),self.index,start,self.semantic)
            if patch:
                change,trace=patch
                target=text[:off]+change+text[off+len(window)-start:]
                if target!=text and not competing(text,target,context) and not self.keep_entity(text,target):
                    choices[target]=dict(trace,externalContext=int(bool(start)))
        if len(choices)==1:
            return next(iter(choices.items()))
        if not choices:
            distant=distance19.retrieve(self,text,context)
            if distant and not competing(text,distant[0],context) and not self.keep_entity(text,distant[0]):
                return distant

    def heard_spelling(self,text,value):
        """An ASR reread cannot distinguish competing homophones.

        Require the original context with each disputed position masked to
        favor the replacement. Never convert a pair of established words,
        a grammatical particle or one instance of a repeated expression.
        """
        x,y=clean(text),clean(value)
        if x==y:
            return True
        if len(x)!=len(y) or len(x)>94:
            return False
        changes=[i for i,(a,b) in enumerate(zip(x,y)) if a!=b]
        if len(changes)>4:
            return False
        model=self.semantic.load()
        ids=model.encode(x)
        probes=[]
        def known(seq,i):
            return max([0]+[self.index.words.get(seq[p:q],0)
                       for p in range(max(0,i-3),i+1)
                       for q in range(max(p+2,i+1),min(len(seq),p+4)+1)])
        for i in changes:
            a,b=x[i],y[i]
            if (a not in model.vocab or b not in model.vocab or
                    a in '的地得他她它买卖给找去来没另不否前后' or b in '的地得他她它买卖给找去来没另不否前后' or
                    min(known(x,i),known(y,i))>=6 or
                    re.search('[0-9]',x[max(0,i-2):i+3])):
                return False
            if any(x.count(x[p:p+2])>y.count(x[p:p+2])>0 for p in (i-1,i) if 0<=p<len(x)-1):
                return False
            row=ids.copy()
            row[i+1]=4
            probes.append(row)
        scores=model.predict(probes)
        for row,i in zip(scores,changes):
            margin=float(row[i,model.vocab[y[i]]]-row[i,model.vocab[x[i]]])
            if margin<2.5 or len(changes)>1 and margin<2.7 or (
                    re.search('[A-Za-z]',x[max(0,i-2):i+3]) and margin<7.):
                return False
        return True

    def tidy(self,text):
        """Run the previous formatting pass only when explicitly requested."""
        return super().analyze(text)

    @replay19.request()
    def analyze(self,text,*,context='',terms=None,faithful=None,segments=None,pcm=None,reviews=None):
        value,stats=self._propose(text,context=context,terms=terms,faithful=faithful,
                                  segments=segments,pcm=pcm,reviews=reviews)
        if (isinstance(text,str) and text!=value and (self.faithful if faithful is None else faithful)
                and all(v is None for v in (segments,pcm,reviews))
                and (relations19.veto(text,value,context) or
                     lexical19.stable_reading(self,text,context,value,stats))):
            return text,dict(keepRelation=1)
        return value,stats

    def _propose(self,text,*,context='',terms=None,faithful=None,segments=None,pcm=None,reviews=None):
        if not isinstance(context,str):
            raise TypeError('Expected plain text context')
        plain=(self.faithful if faithful is None else faithful) and all(
            v is None for v in (segments,pcm,reviews))
        if plain and terms:
            # Protection is a veto, not a different recognition mode. It must
            # leave all of the usual fidelity checks and prior turns in effect.
            value,stats=self.analyze(text,context=context,faithful=faithful)
            if term_change(text,value,terms):
                return text,dict(keepTerm=1)
            return value,stats
        if plain and isinstance(text,str) and LITERAL.search(text):
            return text,dict(verbatim=1)
        if plain and isinstance(text,str):
            from across19 import OPEN,ROLE_LABEL,KEEP_FORM
            from revise19 import SLIP
            # An explicit change of mind supplies competing values. Copying
            # the first subject into a terse second phrase can corrupt both.
            if (ROLE_LABEL.search(text) or SLIP.search(text) or KEEP_FORM.search(text)
                    or any(OPEN.match(t) for t in text.split('\n')[1:])):
                return text,dict(keepSpoken=1)
        if plain and isinstance(text,str) and len(context)<=distance19.HISTORY:
            import binding19
            owner=binding19.resolve(self,text,context)
            if owner:
                return owner
        context=context[-distance19.HISTORY:]
        if (plain and isinstance(text,str) and
                re.search(r'前者|后者|第[一二][个项套种款台]|[前后]面那[个项]',context+text)):
            selected=ordinal19.resolve(self,text,context)
            if selected:
                return selected
        if plain and isinstance(text,str) and (
                SCOPE_BREAK.search(text) or separate_mentions(text,context) or ordinal19.competing(text,context)):
            return text,dict(keepScope=1)
        if plain and context and isinstance(text,str) and (
                LITERAL.search(context) or SCOPE_BREAK.search(context) or refer19.blocked(context) or
                distance19.COMPETING.search(context) or re.search('简称|缩写|短称|别名',context+text)):
            return text,dict(keepPriorScope=1)
        value,stats=super().analyze(text,context=context,terms=terms,faithful=faithful,
                                    segments=segments,pcm=pcm,reviews=reviews)
        if not plain or not isinstance(text,str) or not text.strip():
            return value,stats
        if any(v and 'fallback' in k.lower() for k,v in stats.items()):
            return value,stats
        x,y=clean(text),clean(value)
        contrast=multiple(text,context)
        if (contrast and not context and len(x)==len(y) and not stats.get('referenceSpelling')
                and not stats.get('contextSpelling') and '分别' in text):
            contrast=multiple(text.replace('分别',''),context)
        if x!=y and (contrast or competing(text,value,context)
                or len(MEASURES.findall(text))>=2 and len(x)==len(y)):
            return text,dict(keepContrast=1)
        if len(y)<len(x) and re.sub('[嗯呃]','',x)==re.sub('[嗯呃]','',y):
            return text,dict(keepInterjection=1)
        if stats.get('senseAccepted') and self.ambiguous(x,y):
            return text,dict(keepSense=1)
        place=False
        if x!=y and len(x)==len(y):
            if self.keep_entity(x,y):
                return text,dict(keepProperName=1)
            if not stats.get('contextSpelling'):
                place=any(a!=b and PLACE.search(x[max(0,i-2):i+6]) and self.index.distance(a,b)==0
                          for i,(a,b) in enumerate(zip(x,y)))
        if not permit_identity(text,value):
            return text,dict(keepIdentity=1)
        if x!=y and not contrast and len(context)+len(text)>=94 and len(text)<=480:
            # A supported remote name can supersede a speculative expansion
            # over the same span, but never a different, unrelated edit.
            direct=self.reference(text,context)
            if direct:
                proposal,proof=direct
                if clean(proposal)==y:
                    return direct
                if proof.get('distantReference') and proof.get('referenceCopy'):
                    pos,stop,_=changed_region(x,clean(proposal))
                    start,end,_=changed_region(x,y)
                    if pos==stop and start<=pos+1 and end>=pos-1 and end-start<=2:
                        return direct
        if x==y or len(x)<=len(y) and len(text)<=94 and (not context or stats.get('textRestored')):
            match=self.reference(text,context)
            if match:
                proposed,info=match
                if x==y or clean(proposed)==y:
                    return match
                if relations19.anchored(text,value,proposed,info):
                    return match
                if info.get('referenceCopy') and info.get('referenceBoundary',-1)>-.19:
                    # An explicit repeated phrase outranks an unanchored fragment.
                    a,b,c=changed_region(x,clean(proposed))
                    left,right,_=changed_region(x,y)
                    overlap=(a==b and left<=a+1 and right>=a-1)
                    if overlap and not CONTRAST.search(text):
                        return match
        if (x==y and text!=value and REVISION_PAUSE.search(text) and
                len(HARD.findall(text))>=2 and re.search('[。！？!?]$',text)):
            return text,dict(keepRevisionPause=1)
        if x!=y and not lexical19.allow(self,text,x,y,stats,context,place):
            return text,dict(keepLexical=1)
        return value,stats


@replay19.request()
def revise(editor,text):
    """Explicit user-requested revision preview. Never run in ordinary dictation."""
    if isinstance(text,str) and LITERAL.search(text):
        return text,dict(verbatim=1)
    # One stack-local cache per preview. The two heads can read the
    # same encoded sentence. Always erase the cache, including on errors.
    state=(editor,{}, {})
    token=_ACTIVE.set(state)
    try:
        return _preview(editor,text)
    finally:
        state[1].clear()
        state[2].clear()
        _ACTIVE.reset(token)


def _preview(editor,text):
    from revise19 import revise as run
    import projection19,repairframe19,paragraph19,named19
    if named19.disputed(text):
        return text,dict(keepRecord=1,revisionDeferred=1,disputedIntent=1)
    import retime19
    if (checked:=retime19.preview(editor,text)):
        return checked
    if (period:=named19.periods(editor,text)):
        return period
    if (late:=named19.entry(editor,text)):
        return late
    if (scoped:=paragraph19.scoped(editor,text)):
        return scoped
    initial=projection19.apply(editor,text,run)
    if initial[1].get('keepRecord'):
        return initial
    return projection19.projection_check(text,repairframe19.apply(editor,text,initial))
