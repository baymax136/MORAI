"""Two-level local editor. Evidence from timing is optional, never an edit command."""
import argparse
from collections import Counter
from pathlib import Path
import hashlib
import json
import re
import sys
import threading
import numpy as np
import onnxruntime as ort
from polish import Editor as FastEditor, LITERAL, RISK
from clause_policy import SENSES
from codec import LEX, MARKS, NORMAL, split
from cadence import align, hints, inputs

CUE = re.compile(r'不对不对|不对|口误|说错了|我是说|我说的是|[啊噢哦]不|更正一下|改口')
FILLER = re.compile(r'(?:[呃嗯额啊诶哎]+(?:那个|就是|这个)?|怎么说呢|就是那个)$')
REPEAT = re.compile(r'强调|再说一遍|照着念|原话|一字不改|逐字|原文|反复说|重复一遍|不要改|输入的内容是')
PROTECT = re.compile(r'[a-zA-Z0-9_零〇一二三四五六七八九十百千万亿两幺%％¥]|密码|验证码|账号|身份证|金额|合同|银行卡|改价')
NOT = re.compile(r'不|没|别|禁止|必须|未|无须|不要|无需|取消|勿|否')
END = re.compile(r'[。！？；\n]')
STRONG = re.compile(r'上传|付款|删除|撤销|运行|安装|推送|执行|转账|发布|提交|清空|退款|汇款|下单|扣款|转给|发给|寄给|发送|授权')
LITERAL_CONTEXT = re.compile(r'字面|这个词|原样|保留原|写作|拼写|同音|指的是这个字')
TAIL = re.compile(r'^(?:啊|吧|呢|吗|呀|哦|了|的|也|和|又|再|真|太|可|才|很|但|却|还)$')


def digest(p):
    with p.open('rb') as f:
        return hashlib.file_digest(f,'sha256').hexdigest()


def soft(x):
    e=np.exp(x-x.max(axis=-1,keepdims=True))
    return e/e.sum(axis=-1,keepdims=True)


class SpeechGenerator:
    def __init__(self,root,config,threads):
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=threads
        opts.inter_op_num_threads=1
        opts.add_session_config_entry('session.intra_op.allow_spinning','0')
        def graph(name):
            if config['files'][name]!=digest(root/name):
                raise ValueError('Wrong generator weights')
            return ort.InferenceSession(str(root/name),opts,providers=['CPUExecutionProvider'])
        self.listen=graph('listen.onnx')
        self.generate=graph('generate.onnx')
        self.chars={v:k for k,v in config['tokens'].items()}

    def propose(self,feats):
        # Use the same causal prefix as teacher forcing. Invalid, incomplete or
        # overlapping sequences never produce a partial correction.
        mem,mask,evidence=self.listen.run(None,{'features':np.array([feats],dtype=np.int64)})
        support=soft(evidence[0])
        vocab=len(self.chars)
        history,roles=[0],[0]
        changes=[]
        left=None
        for _ in range(19):
            scores=self.generate.run(None,dict(memory=mem,mask=mask,
                history=np.array([history],dtype=np.int64),roles=np.array([roles],dtype=np.int64)))[0]
            prob=soft(scores[0,-1])
            token=int(prob.argmax())
            confidence=float(prob[token])
            if not token:
                return (changes if left is None else []),support
            if token<vocab:
                if left is not None or not changes or len(changes[-1][2])>=8:
                    break
                changes[-1][2]+=self.chars[token]
                changes[-1][3]=min(changes[-1][3],confidence)
                role=0
            elif left is None:
                left=token-vocab
                if changes and left<changes[-1][1]:
                    break
                conf=confidence
                role=1
            else:
                right=token-vocab+1
                if right<=left or right>len(support):
                    break
                changes.append([left,right,'',min(conf,confidence)])
                left=None
                role=2
            history.append(token)
            roles.append(role)
        return [],support


def cuts(words,marks,gaps):
    """Bound generation cost and prevent edits across paragraphs."""
    start=0
    for i,m in enumerate(marks):
        if '\n' in m or i-start>=30 and END.search(m) or i-start>=50 and (m or gaps[i] is not None) or i-start>=84:
            yield start,i+1
            start=i+1
    if start<len(words):
        yield start,len(words)


def chain(early,later):
    # The abandoned take(s) must reappear, in order, at the start of
    # the final take. No free dropping of new entities or of whole sentences.
    if len(later)<3 or len(early)<2:
        return False
    old=FILLER.sub('',early)
    i=0
    takes=[]
    while i<len(old) and len(takes)<4:
        j=0
        while i+j<len(old) and j<len(later) and old[i+j]==later[j]:
            j+=1
        if not j:
            return False
        takes.append(j)
        i+=j
        m=re.match(r'(?:[呃嗯额啊]+(?:就是|那个)?|怎么说呢)',old[i:])
        if m:
            i+=len(m.group())
    return i==len(old) and bool(takes) and max(takes)>=2 and max(takes)<len(later)


def revise(early,left,right):
    match=CUE.search(early)
    if match is None:
        return False
    former,verb=early[:match.start()],early[match.end():]
    if (not former or len(former)>8 or len(verb)>5 or not right or
            NOT.search(former+verb+right[:1]) or re.search(r'也不对|还是|或者|不合适|不正确',right[:9])):
        return False
    # Require a shared predicate, or two explicit colors.
    return bool(verb and left.endswith(verb) or
                re.fullmatch(r'[一-鿿]{1,3}色',former) and re.match(r'[一-鿿]{1,3}色',right))


def valid_drop(w,m,g,a,b,confidence,support):
    before=''.join(w[:a])
    early=''.join(w[a:b])
    later=''.join(w[b:])
    if (not later or len(early)>32 or any(c in early for c in '“”‘’《》()（）') or
            any('？' in x or '！' in x or '：' in x or '\n' in x for x in m[a:b]) or
            PROTECT.search(re.sub('周[一二三四五六日天]|星期[一二三四五六日天]','',early) if later.startswith(FILLER.sub('',early)) else early) or STRONG.search(early) or REPEAT.search(before[-18:]+early)):
        return False
    if g[b] is not None and g[b]>=3500:
        return False
    strength=float(support[a:b,1].mean())
    if revise(early,before,later):
        return confidence>.68 and strength>.55 and not any('？' in x for x in m[b:b+6])
    # The next clause must have content extending the failed take.
    rest=later
    for j,mark in enumerate(m[b:]):
        if mark:
            rest=''.join(w[b:b+j+1])
            break
    # ASR often inserts a comma into both attempts. A confirmed pause at
    # the join plus identical wording permits looking past this comma.
    if (g[b] is not None and 120<=g[b]<=2100 and len(early)>=5 and
            later.startswith(early) and len(later)>len(early)+1 and confidence>.88 and
            strength>.78 and not END.search(m[b+len(early)-1])):
        rest=later
    if not rest or not chain(early,rest):
        return False
    if (re.match(r'^(?:不要|可以|好好|慢点|快点|注意|谢谢|真的|非常|一定要|不行|再见)$',early)
            or len(early)<=3 and rest.startswith(early) and TAIL.match(rest[len(early):])):
        return False
    if rest.startswith(early):
        tail=rest[len(early):]
        if (early.endswith(('我','你','他','她','它','我们','你们','他们','她们')) and tail.startswith('的') or
                re.search('的意思|的原因|的理由|就是指|的目的|也要|也是|都要|都得|也得',tail[:4]) or
                re.search('能不能|可不可以|要不要|有没有|会不会|是不是|行不行|是否|去哪|怎么|为什么|多少',early)
                and (re.search('问|想知道|不清楚|不确定|告诉|讨论|确认',before) or
                     re.match('还[得要]|得看|取决于|就看|要看|谁也|看情况',tail))):
            return False
    if NOT.search(early) and not rest.startswith(re.split(r'嗯|呃',early)[0]) and not early.startswith(rest[:2]):
        return False
    boundary=bool(m[b-1]) or g[b] is not None and 120<=g[b]<1500
    return confidence>(.42 if boundary else .65) and strength>(.42 if boundary else .65)


def valid_change(w,m,a,b,new,confidence,support,terms):
    if confidence<.78 or len(new)!=b-a or float(support[a:b,2].mean())<.6:
        return False
    text=''.join(w)
    if LITERAL_CONTEXT.search(text):
        return False
    # A new spelling must correspond to a complete learned word, including
    # every changed character. The decoder cannot invent a new name.
    edited=''.join(w[:a])+new+''.join(w[b:])
    for wrong,right in terms:
        for i in range(max(0,a-len(wrong)+1),a+1):
            if i+len(wrong)<b or any(m[i:i+len(wrong)-1]):
                continue
            if ''.join(w[i:i+len(wrong)])==wrong and edited.startswith(right,len(''.join(w[:i]))):
                senses=SENSES.get(wrong)
                context=''.join(w[max(0,i-20):i+len(wrong)+20])
                if senses and (not re.search(senses[0],context) or re.search(senses[1],context)):
                    return False
                if PROTECT.search(wrong+right) or STRONG.findall(text)!=STRONG.findall(edited):
                    return False
                return True
    return False


def interrupted(segments,pcm):
    """Find strongly supported interrupted ASR segments. Word-level stamps
    use the normal decoder instead. Silence alone cannot activate this rule.
    """
    raw=np.frombuffer(pcm,dtype='<i2')
    offset=0
    for head,next_part in zip(segments,segments[1:]):
        a,punct=split(head['text'])
        start=offset
        offset+=len(a)
        delay=next_part['start']-head['end']
        duration=head['end']-head['start']
        if not (4<=len(a)<=20 and 500<=duration<=5100 and 80<=delay<=2200):
            continue
        b,marks=split(next_part['text'])
        if (len(b)<len(a)+3 or b[:len(a)]!=a or
                any(s in ('？','！','：','；','。\n') for s in punct) or
                END.search(marks[len(a)-1])):
            continue
        phrase=''.join(a)
        tail=''.join(b[len(a):len(a)+6])
        if (PROTECT.search(phrase) or NOT.search(phrase) or STRONG.search(phrase) or
            REPEAT.search(phrase+tail) or re.search('意思是|口号|强调|提问|可就|的目的|的意思|的原因|的理由',tail)
            or phrase.endswith(('他','她','我','你','它','们')) and tail.startswith('的')):
            continue
        # A clipped take has speech close to the cut. Normal endpointed
        # phrases with a quiet tail should never pass on a textual match alone.
        data=raw[round(head['start']*16):round(head['end']*16)].astype(np.float32)
        frames=len(data)//320
        energy=np.sqrt((data[-frames*320:].reshape(frames,320)**2).mean(-1))
        floor=max(90.,float(np.percentile(energy,85))*.12)
        if np.count_nonzero(energy[-5:]>floor)<2 or energy[-2:].max()<floor:
            continue
        yield start,offset


class Editor:
    edition='0.7'
    def __init__(self,folder,threads=4):
        self.folder=Path(folder)
        cfg=self.config=json.loads((self.folder/'generator.json').read_text('utf8'))
        if cfg.get('version')!='0.7':
            raise ValueError('Expected MORAI-Polish 0.7')
        for file in ('vocab.json','morai-polish.onnx','morai-anchor.onnx'):
            if digest(self.folder/file)!=cfg['files'][file]:
                raise ValueError('Invalid fast path')
        self.fast=FastEditor(self.folder,threads)
        self.threads=threads
        self._model=None
        self._lock=threading.Lock()
        terms=json.loads((self.folder/'vocab.json').read_text('utf8'))['contextTerms']
        self.terms=[(wrong,right) for right,bads in terms.items() for wrong in bads if len(wrong)==len(right)]
        self.bad=re.compile('|'.join(re.escape(x[0]) for x in self.terms))

    def warm(self):
        with self._lock:
            if self._model is None:
                model=SpeechGenerator(self.folder,self.config,self.threads)
                self._model=model
        return self._model

    def trigger(self,w,m,g):
        s=''.join(w)
        echo=hints(w)
        if len(w)<4 or REPEAT.search(s) or not re.search('[一-鿿]',s):
            return False
        return bool(CUE.search(s) or self.bad.search(s) or re.search(r'嗯|呃|怎么说呢',s) or
                    any(v>=6 or v>=5 and (m[j-1] or (g[j] or 0)>100) for j,v in enumerate(echo)))

    def propose(self,w,m,g):
        if not self.trigger(w,m,g):
            return None
        return self.warm().propose(inputs(w,m,g,self.fast.vocab))

    def polish(self,text,*,segments=None,pcm=None):
        return self.analyze(text,segments=segments,pcm=pcm)[0]

    def analyze(self,text,*,segments=None,pcm=None):
        stats=Counter()
        if not text.strip() or LITERAL.search(text):
            return text,dict(literal=1)
        w,m=split(text)
        if not w:
            return text,dict(literal=1)
        try:
            g,counts=align(text,segments,pcm)
            stats.update(counts)
        except (ValueError,KeyError,TypeError,IndexError,OverflowError):
            g=[None]*len(w)
            stats['badTiming']=1
        pos=[p for p in LEX.finditer(text) if NORMAL.get(p[0],p[0]) not in MARKS and p[0]!='\n']
        if len(pos)!=len(w):
            return self.fast.polish(text),dict(fallback=1)
        if segments and pcm is not None and not stats['badTiming'] and len(segments)>1:
            trims=list(interrupted(segments,pcm))
            if trims:
                # Work backwards so preceding character offsets remain valid.
                for first,last in reversed(trims):
                    text=text[:pos[first].start()]+text[pos[last].start():]
                    del g[first:last]
                    g[first]=None
                stats['joined']=len(trims)
                w,m=split(text)
                pos=[p for p in LEX.finditer(text) if NORMAL.get(p[0],p[0]) not in MARKS and p[0]!='\n']
                if len(w)!=len(g) or len(w)!=len(pos):
                    return self.fast.polish(text),dict(fallback=1)
        # A long gap before the same phrase may signal a second request.
        # Preserve both takes even when the text-only editor prefers to join.
        boundaries=[j for j,ms in enumerate(g) if j and ms is not None and ms>=3500
                    and any(w[j-k:j]==w[j:j+k] for k in range(2,min(18,j,len(w)-j)+1))]
        if boundaries:
            stats['separate']=len(boundaries)
            at=[0]+[pos[j].start() for j in boundaries]+[len(text)]
            return '\n'.join(self.fast.polish(text[l:r].strip()) for l,r in zip(at,at[1:])),dict(stats)
        patches=[]
        for l,r in cuts(w,m,g):
            words,marks,gaps=w[l:r],m[l:r],g[l:r]
            stats['chunks']+=1
            try:
                result=self.propose(words,marks,gaps)
            except (OSError,RuntimeError,ValueError,ort.capi.onnxruntime_pybind11_state.Fail,
                    ort.capi.onnxruntime_pybind11_state.InvalidArgument,
                    ort.capi.onnxruntime_pybind11_state.RuntimeException):
                stats['fallback']+=1
                continue
            if result is None:
                continue
            stats['generated']+=1
            changes,support=result
            for a,b,new,p in changes:
                stats['proposed']+=1
                if new:
                    if not valid_change(words,marks,a,b,new,p,support,self.terms):
                        continue
                    end=pos[l+b-1].end()
                    stats['replaced']+=1
                else:
                    if not valid_drop(words,marks,gaps,a,b,p,support):
                        continue
                    end=pos[l+b].start()
                    stats['dropped']+=1
                patches.append((pos[l+a].start(),end,new))
        candidate=text
        for left,right,s in reversed(patches):
            candidate=candidate[:left]+s+candidate[right:]
        if patches and RISK.findall(text)!=RISK.findall(candidate):
            candidate=text
            stats['veto']+=1
        return self.fast.polish(candidate),dict(stats)


def main():
    p=argparse.ArgumentParser()
    p.add_argument('--model',type=Path,default=Path(__file__).parent)
    p.add_argument('--threads',type=int,default=4)
    p.add_argument('--jsonl',action='store_true')
    a=p.parse_args()
    editor=Editor(a.model,a.threads)
    if not a.jsonl:
        print(editor.polish(sys.stdin.buffer.read().decode('utf8').strip()))
        return
    for raw in sys.stdin.buffer:
        try:
            item=json.loads(raw)
            s,counts=editor.analyze(item['text'],segments=item.get('segments'))
            result=dict(text=s,stats=counts)
        except (TypeError,ValueError,KeyError,AttributeError):
            result=dict(error='Invalid input')
        print(json.dumps(result),flush=True)


if __name__=='__main__':
    main()
