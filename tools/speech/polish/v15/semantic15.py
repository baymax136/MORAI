"""Open character repair using tied MLM scores. No substitution pairs or topic anchors."""
from collections import Counter
from pathlib import Path
import re,json,hashlib,threading
import numpy as np
import onnxruntime as ort
from phonetic13 import fixed,forbidden,clean,HAN
from context12 import safe_change
from engine import NOT

LITERAL=re.compile(r'地址|号码|原样|原字|发音|拼音|怎么读|怎么写|取名|别名|改名|保留原|逐字|隐私|身份证|用户名|验证码|账号|密码|护照|电话|笔名|署名|人名|昵称|名字|收件|地名|文件名|公司名|品牌|书名|(?:https?|ftp)://|[<>@#=\\/\x60“”‘’「」《》"]')
# Keep grammatical alternations and speaker referents out of single-glyph restoration.
PROTECTED=set('他她它您妳我你咱的得地着过这那哪啊哦嗯呃呀吗啦吧么呢了嘛唉喔')
BREAK=re.compile(r'[\r\n。!?！？；;]+')
CREDENTIAL=re.compile('[a-zA-Z0-9_]')
def admissible(x,y):
    return (len(x)==len(y) and x!=y and safe_change(x,y) and NOT.findall(x)==NOT.findall(y)
            and not any(a!=b and (a in PROTECTED or b in PROTECTED) for a,b in zip(x,y)))

def reliable(source,changed,text,i,j,index,terms):
    if not admissible(source,changed) or not HAN.fullmatch(source+changed):return False
    if fixed(source) or fixed(changed):return False
    if CREDENTIAL.search(text[max(0,i-1):i]+text[j:j+1]):return False
    if any(word in text and any(m.start()<j and m.end()>i for m in re.finditer(re.escape(word),text)) for word in terms):return False
    if index.distance(source,changed)>1:return False
    if text[max(0,i-2):j+2].count(source)>=2 and len(source)>1:return False
    return True

def channels(index,original,predicted):
    return [index.distance(x,y) for x,y in zip(original,predicted)]

class Semantic:
    def __init__(self,root,config,threads,index):
        self.root=Path(root)
        self.index=index
        self.threads=threads
        self.config=config
        self.model=None
        self.lock=threading.Lock()

    def load(self):
        if self.model is not None:return self
        with self.lock:
            if self.model is not None:return self
            for name in ('context.onnx','characters.json'):
                if hashlib.sha256((self.root/name).read_bytes()).hexdigest()!=self.config['files'][name]:
                    raise ValueError('Unverified context model')
            self.vocab=json.loads((self.root/'characters.json').read_text('utf8'))
            self.inv={v:k for k,v in self.vocab.items()}
            if set(self.inv)!=set(range(len(self.vocab))) or self.inv[4]!='[MASK]':
                raise ValueError('Invalid vocabulary')
            opts=ort.SessionOptions()
            opts.intra_op_num_threads=self.threads
            opts.inter_op_num_threads=1
            opts.add_session_config_entry('session.intra_op.allow_spinning','0')
            self.model=ort.InferenceSession(str(self.root/'context.onnx'),opts,providers=['CPUExecutionProvider'])
        return self

    def predict(self,rows):
        if not 1<=len(rows)<=8 or any(len(row)>96 or row[0]!=2 or row[-1]!=3 for row in rows):
            raise ValueError('Invalid semantic batch')
        data=np.zeros((len(rows),max(map(len,rows))),dtype=np.int64)
        for i,row in enumerate(rows):data[i,:len(row)]=row
        results=self.model.run(None,{'ids':data})[0]
        if results.shape!=(*data.shape,len(self.inv)) or not np.isfinite(results).all():
            raise ValueError('Invalid prediction')
        return results[:,1:-1]

    def suggestions(self,text,terms,stats):
        self.load()
        seq=[2]+[self.vocab.get(c.lower(),1) for c in text]+[3]
        logits=self.predict([seq])[0]
        stats['semanticWindows']+=1
        spans=[]
        # Rank characters within compatible pronunciations. The most likely
        # unrestricted completion often reads naturally but sounds different.
        for i,code in enumerate(logits.argmax(-1)):
            a=text[i]
            if seq[i+1]<5 or code==seq[i+1] or not HAN.fullmatch(a):continue
            row=logits[i]
            top=row[code]
            choices=[]
            for j in np.argpartition(row,-14)[-14:]:
                b=self.inv[j]
                if (a==b or len(b)!=1 or not HAN.fullmatch(b) or top-row[j]>5
                        or row[j]<=row[seq[i+1]]):continue
                d=self.index.distance(a,b)
                if (d==0 or j==code and d<=1):choices.append((row[j]-d*3,int(j)))
            if not choices:continue
            _,best=max(choices)
            b=self.inv[best]
            delta=float(row[best]-row[seq[i+1]])
            if spans and spans[-1][1]==i:
                l,_,out,d=spans.pop()
                spans.append((l,i+1,out+b,d+[delta]))
            else:spans.append((i,i+1,b,[delta]))
        resolved=[]
        for i,j,b,margins in spans:
            options=[]
            # Never replace half of a known compound with a broken fragment.
            # Look up all same-reading words, without any sense-specific mapping.
            for start in range(max(0,i-1),j):
                end=start+2
                old=text[start:end]
                if len(old)!=2 or not HAN.fullmatch(old):continue
                for new in self.index.matches.get(self.index.read(old),()):
                    if old==new or not all(c in self.vocab for c in new):continue
                    pos=[k for k in range(2) if old[k]!=new[k]]
                    if not any(i<=start+k<j and new[k]==b[start+k-i] for k in pos):continue
                    values=[float(logits[start+k,self.vocab[new[k]]]-logits[start+k,self.vocab[old[k]]]) for k in pos]
                    if min(values)<-2 or sum(values)<2:continue
                    rank=sum(values)+min(4.,self.index.words[new]/4)
                    if old in self.index.words:rank+=2
                    a,c=start+min(pos),start+max(pos)+1
                    options.append((rank,a,c,new[min(pos):max(pos)+1],values))
            if options:
                _,p,q,word,values=max(options)
                if p<=i and q>=j:i,j,b,margins=p,q,word,values
            patched=text[:i]+b+text[j:]
            reject=False
            for t in range(i,j):
                # A compound may be completely new. Retain the character path
                # when there is no contradictory lexical boundary evidence.
                prev=self.index.support(text,t,t+1)
                after=self.index.support(patched,t,t+1)
                if prev and not after and j-i==1:reject=True
                if prev and after and j-i==1 and self.index.distance(text[t],patched[t])>0:reject=True
            if reject or any(p<j and q>i for p,q,*_ in resolved):continue
            resolved.append((i,j,b,margins))
        options=[]
        views=[]
        for i,j,b,margins in resolved:
            a=text[i:j]
            if len(a)>3 or sum(margins)<1.4 or not reliable(a,b,text,i,j,self.index,terms):continue
            # Hide the whole proposed change. The rerun cannot copy the ASR confusion.
            masked=seq.copy()
            masked[i+1:j+1]=[4]*(j-i)
            corrected=seq.copy()
            corrected[i+1:j+1]=[self.vocab[c] for c in b]
            options.append((i,j,b,margins))
            views.extend([masked,corrected])
            if len(options)==4:break
        if not views:return
        scores=self.predict(views)
        stats['semanticChecks']+=len(options)
        for n,(i,j,b,margins) in enumerate(options):
            masked,correct=scores[2*n:2*n+2]
            left,right=views[2*n+1],seq
            hidden=[];restored=[];gap=[]
            for t in range(i,j):
                x,y=right[t+1],left[t+1]
                hidden.append(float(masked[t,y]-masked[t,x]))
                gap.append(float(masked[t].max()-masked[t,y]))
                restored.append(float(correct[t,y]-correct[t,x]))
            # For competing homophones require evidence in three views.
            # A high score for a frequent word alone is not sufficient.
            sound=max(channels(self.index,text[i:j],b))
            yield i,j,b,(min(margins),sum(margins)/len(b),min(hidden),sum(hidden)/len(b),
                         min(restored),max(gap),sound)

    @staticmethod
    def accept(values):
        low,mean,least,context,stable,diff,phone=values
        return (low>=.65 and mean>=2.2+phone*2.8 and least>=.4 and context>=2.8+phone*2
                and stable>=4.0 and diff<=4.5 and mean+context>=7.7+phone*6)

    def repair(self,text,stats,terms=()):
        if len(text)>3072 or len(text)<6 or forbidden(text) or LITERAL.search(text):return text
        terms=tuple(x for x in terms[:64] if isinstance(x,str) and 1<=len(x)<=32) if isinstance(terms,(list,tuple)) else ()
        output=list(text)
        start=0
        for stop in [m.end() for m in BREAK.finditer(text)]+[len(text)]:
            if stats['semanticWindows']>=24:break
            for lo in range(start,stop,68):
                left=max(start,lo-12)
                right=min(stop,lo+80)
                window=text[left:right]
                if len(HAN.findall(window))==0 or sum(len(x) for x in HAN.findall(window))<6:continue
                for i,j,to,values in self.suggestions(window,terms,stats):
                    p,q=left+i,left+j
                    if not lo<=p<lo+68 or not self.accept(values):continue
                    if ''.join(output[p:q])!=text[p:q]:continue
                    output[p:q]=to
                    stats['semanticEdits']+=1
            start=stop
        result=''.join(output)
        if result!=text and not admissible(text,result):
            stats['semanticVeto']+=1
            return text
        return result

    def restore(self,text,heard,stats):
        """Allow a single medial omission only with acoustic and contextual agreement."""
        original=clean(text)
        if (not 7<=len(original)<=80 or not HAN.fullmatch(original) or len(heard)!=2 or
            LITERAL.search(text) or forbidden(text) or fixed(text)):return text
        target=clean(heard[0])
        if (target!=clean(heard[1]) or not HAN.fullmatch(target) or len(target)!=len(original)+1 or
                fixed(target) or forbidden(target) or LITERAL.search(target)):return text
        holes=[i for i in range(2,len(original)-1) if original==target[:i]+target[i+1:]]
        if len(holes)!=1:return text
        i=holes[0]
        if target[i] in PROTECTED or target[i] in target[i-1:i]+target[i+1:i+2]:return text
        offsets=[m.start() for m in re.finditer('[一-鿿]',text)]
        p=offsets[i]
        if p!=offsets[i-1]+1:return text
        self.load()
        ids=[2]+[self.vocab.get(c,1) for c in target]+[3]
        if ids[i+1]<5:return text
        masked=ids.copy()
        masked[i+1]=4
        stats['omissionChecks']+=1
        scores=self.predict([masked,ids])[:,i]
        if not all(row.argmax()==ids[i+1] and row.max()-np.partition(row,-2)[-2]>=2 for row in scores):
            return text
        result=text[:p]+target[i]+text[p:]
        if not safe_change(text,result):return text
        stats['omissionRestored']+=1
        return result
