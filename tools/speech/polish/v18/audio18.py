"""One-turn 16 kHz PCM evidence and local Qwen3-ASR 1.7B transcription.

Only the recognizer gets audio. It has no reference, draft, prior request,
or language model prompt. No waveform is saved by this module.
"""
from collections import Counter
import ctypes as ct
from difflib import SequenceMatcher
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

import numpy as np


MODEL = 'Qwen3-ASR-1.7B-Q5_K_M.gguf'
WEIGHTS = '034c557fe92ff8fcd9a9c041cbdaad347be0a86a58d3a348f63cf3f0180879d0'
LIBRARY = '1d4f8d5a6142608823abd63fe027e3198eaba3521224082c569d5c58c1bb0720'
RATE = 16000
MAX_PCM = 24*RATE*2
DLLS = {
    'ggml-base.dll': 'c2d75631cb943a3b9911f0c6ce7182dde09137189f64cef2abb4cc35d6d90a09',
    'ggml-cpu-alderlake.dll': '50efa299ee67eadb59bc6e0462edbcdf46fb619dfe9c5ab8e27e30642a2640aa',
    'ggml-cpu-cannonlake.dll': '6da604f85135bee7f3061de58d257f91be3d19a3acfe95c3945a6abc67140fbc',
    'ggml-cpu-cascadelake.dll': '3f28b5ae4087f63ae08db37713b8c98dedb8ff223ec04f6482d02b31ec27ac94',
    'ggml-cpu-haswell.dll': 'f8ec8485509a4016840c0fec22a4eed6cb96b52cbbdfb18a682d14c76830a184',
    'ggml-cpu-icelake.dll': '67f56348fd35b52e2d6b8b419d5fa1de18ec04c5b4be9fda11ee890db1962f36',
    'ggml-cpu-sandybridge.dll': 'e237502095df50e1b44af275fa4be9492404fa14fdfdb865a07a8ca54b4a833f',
    'ggml-cpu-skylakex.dll': 'f9cb025aa0823e86c2721c12b00a2322b0ed64aea87ad25ba54c5c98ae4b4802',
    'ggml-cpu-sse42.dll': '95fca03152284125ce44fb839e2bce1ad90494661365e91c70028894f947eca5',
    'ggml-cpu-x64.dll': '90b9333c44ab14934c8e1a9861b9eb37066316c16cd28a3d7c75f505b246e291',
    'ggml-vulkan.dll': '7176d18c9f5b91035c1282b5db0e6bfe8d7e9972dda6610f16d3654052ae825a',
    'ggml.dll': '93bfb4fab316dd528ea1a67a6046dbc5cb80466e3c431191dd5520722cc42778',
    'onnxruntime_providers_shared.dll': '1f8b8ebfb07aad2c692669ba77c45b5a24e72b9c708bc3f2be4103ff29370c60',
    'onnxruntime.dll': 'b9f6713c3602a4742680a7e6a77e3f9ac4a676ad9447bce609e53efcda795d7e',
    'sherpa-onnx-c-api.dll': '8a3171ec36da082746bfd0146b8f38622caece6f89cc870d247be353bc68f5bd',
    'sherpa-onnx-cxx-api.dll': '68053fa4110c50669d0a0461c5dd4cdc93a41369b10e1bff6da0870b0bd5eedf',
    'transcribe.dll': '1d4f8d5a6142608823abd63fe027e3198eaba3521224082c569d5c58c1bb0720',
}


def verified(folder, name, digest):
    parent = Path(folder).resolve(strict=True)
    path = (parent/name).resolve(strict=True)
    if not path.is_relative_to(parent) or not path.is_file():
        raise ValueError('Invalid local ASR path')
    with path.open('rb') as handle:
        if hashlib.file_digest(handle,'sha256').hexdigest()!=digest:
            raise ValueError('Unrecognized local ASR component: '+path.name)
    return path


def checked(pcm):
    if not isinstance(pcm,(bytes,bytearray,memoryview)) or not 7680<=len(pcm)<=MAX_PCM or len(pcm)%2:
        raise ValueError('Expected 0.24–24 s of mono 16 kHz signed PCM16LE')
    chunk=bytes(pcm)
    if len(chunk)!=len(pcm):
        raise ValueError('Expected a byte buffer')
    return chunk


class _Native:
    """One reusable Windows transcribe.cpp session, closed by the context manager."""
    def __init__(self, binpath, sayit):
        dll=verified(binpath,'target/release/transcribe.dll',LIBRARY)
        if set(p.name for p in dll.parent.glob('*.dll'))!=set(DLLS):
            raise ValueError('Unexpected ASR runtime files')
        for name,digest in DLLS.items():
            verified(dll.parent,name,digest)
        model=verified(sayit,MODEL,WEIGHTS)
        self.lock=threading.RLock()
        self.handle=os.add_dll_directory(str(dll.parent))
        p=ct.c_void_p
        self.model,self.session=p(),p()
        try:
            lib=ct.CDLL(str(dll))

            def bind(key, result, *args):
                fn=getattr(lib,'transcribe_'+key)
                fn.restype,fn.argtypes=result,args
                return fn

            self.free_session=bind('session_free',None,p)
            self.free_model=bind('model_free',None,p)
            self.run=bind('run',ct.c_int,p,p,ct.c_int,p)
            self.text=bind('full_text',ct.c_char_p,p)
            self.check(bind('init_backends_default',ct.c_int)())
            load=bind('model_load_file',ct.c_int,ct.c_char_p,p,ct.POINTER(p))
            self.check(load(str(model).encode('utf8'),None,ct.byref(self.model)))
            self.backend=bind('model_backend',ct.c_char_p,p)(self.model).decode()
            start=bind('session_init',ct.c_int,p,p,ct.POINTER(p))
            self.check(start(self.model,None,ct.byref(self.session)))
        except BaseException:
            self.close()
            raise

    @staticmethod
    def check(code):
        if code:
            raise RuntimeError(f'ASR error {code}')

    def decode(self, pcm):
        raw=checked(pcm)
        signal=np.frombuffer(raw,dtype='<i2').astype(np.float32)
        signal/=32768.
        try:
            with self.lock:
                if not self.session:
                    raise RuntimeError('Closed ASR session')
                self.check(self.run(self.session,signal.ctypes.data,signal.size,None))
                return (self.text(self.session) or b'').decode().strip()
        finally:
            signal.fill(0)

    def close(self):
        with self.lock:
            if self.session:
                self.free_session(self.session)
                self.session.value=None
            if self.model:
                self.free_model(self.model)
                self.model.value=None
            if self.handle:
                self.handle.close()
                self.handle=None

    def __enter__(self):
        return self

    def __exit__(self,*unused):
        self.close()


def _worker(binpath,sayit):
    """Binary input with bounded lengths. Never deserialize caller objects."""
    def reply(**packet):
        sys.stdout.buffer.write((json.dumps(packet)+'\n').encode('ascii'))
        sys.stdout.buffer.flush()

    with _Native(binpath,sayit) as native:
        reply(backend=native.backend)
        while True:
            header=sys.stdin.buffer.read(4)
            if not header:
                return
            n=int.from_bytes(header,'little')
            if len(header)!=4 or not 7680<=n<=MAX_PCM or n%2:
                raise ValueError('Invalid ASR request')
            raw=sys.stdin.buffer.read(n)
            if len(raw)!=n:
                raise ValueError('Incomplete ASR request')
            reply(id=signature(raw),text=native.decode(raw))
            del raw


class Recognizer:
    """Isolate transcribe.cpp, ggml and its bundled ORT from the Python CUDA ORT."""
    def __init__(self,binpath,sayit):
        self.lock=threading.RLock()
        home=Path(binpath).resolve(strict=True)
        model=Path(sayit).resolve(strict=True)
        self.child=subprocess.Popen(
            [sys.executable,'-I','-B','-u',str(Path(__file__).resolve()),'--asr',str(home),str(model)],
            cwd=home/'target/release',stdin=subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            self.backend=self._call()['backend']
        except BaseException:
            self.close()
            raise

    def _call(self,raw=None):
        child=self.child
        if child is None:
            raise RuntimeError('Closed ASR session')
        timer=threading.Timer(90,child.kill)
        timer.daemon=True
        timer.start()
        try:
            if raw is not None:
                child.stdin.write(len(raw).to_bytes(4,'little')+raw)
                child.stdin.flush()
            line=child.stdout.readline(65536)
            if not line.endswith(b'\n'):
                raise RuntimeError('Local ASR failed. Check model, runtime hashes and GPU availability.')
            return json.loads(line)
        finally:
            timer.cancel()

    def decode(self,pcm):
        raw=checked(pcm)
        with self.lock:
            reply=self._call(raw)
            if reply.get('id')!=signature(raw) or not isinstance(reply.get('text'),str):
                raise RuntimeError('ASR response is for a different recording')
            return reply['text']

    def close(self):
        with self.lock:
            child,self.child=self.child,None
            if child is None:
                return
            try:
                child.stdin.close()
                child.wait(timeout=5)
            except (subprocess.TimeoutExpired,BrokenPipeError):
                child.kill()
                child.wait()
            finally:
                child.stdout.close()

    def __enter__(self):
        return self

    def __exit__(self,*unused):
        self.close()


def views(pcm):
    """The unmodified recording and two mild speed/padding perturbations."""
    raw=checked(pcm)
    yield raw
    a=np.frombuffer(raw,dtype='<i2')
    for speed,pad in ((.963,1600),(1.034,2720)):
        count=int((len(a)-1)/speed)
        if count+pad+1600>MAX_PCM//2:
            speed=max(speed,(len(a)-1)/(MAX_PCM//2-pad-1600))
            count=int((len(a)-1)/speed)
        signal=np.zeros(count+pad+1600,dtype='<i2')
        signal[pad:pad+count]=np.rint(np.interp(np.arange(count)*speed,np.arange(len(a)),a))
        yield signal.tobytes()


def signature(pcm):
    return hashlib.sha256(b'audio18:16000:1:s16le:'+checked(pcm)).hexdigest()


def review(recognizer,pcm,*,initial=None):
    raw=checked(pcm)
    heard=[initial if i==0 and initial is not None else recognizer.decode(view)
           for i,view in enumerate(views(raw))]
    return dict(id=signature(raw),heard=heard)


HAN=re.compile('[一-鿿]+')
VALID=re.compile(r'[\s一-鿿a-zA-Z0-9，。,、.？！；：!?;:%％]+')
GLYPH=re.compile(r'[一-鿿a-zA-Z0-9]')
LITERAL=re.compile('原话|原文|逐字|原封|原样|保留原|照抄|照读|照着念|别改|不要改|不许改|'
                   '一字不|举例|引号|例如|语录|示例|例句|口令|密码|验证码|账号|身份证|'
                   '卡号|转账|汇款|删除|付款|支付|授权|处方|剂量|毫克|药品|密钥|合同|银行卡|'
                   '命令|执行|http|[《》“”‘’「」『』"\'\\/@#]',re.I)
BROKEN=re.compile('因为|所以|如果|比如|以及|就是|然后|关于|而且|其中|但是|或者|准备把|后来|我觉得|'
                  '虽然|这个|我的|那个|除了|有关|尤其是|接下来|当时|实际上|包括|例如')


def clean(text):
    return ''.join(GLYPH.findall(text))


def activity(pcm):
    x=np.frombuffer(pcm,dtype='<i2')
    frames=x[:len(x)//320*320].reshape(-1,320).astype(np.float32)
    level=frames.std(axis=1)
    # Fraction of 20 ms frames containing enough energy. Exclude DC, digital
    # silence and clipped runs; it is only a gate, not a transcription score.
    floor=max(9.,float(np.percentile(level,90))*.065)
    return int(np.count_nonzero((level>floor)&(level<30500)))


def needs_review(text,pcm):
    """Fast triage only. A sparse transcript is never proof of a missing word."""
    if (not isinstance(text,str) or not 2<=len(text)<=160 or LITERAL.search(text)
            or not VALID.fullmatch(text)):
        return False
    x=clean(text)
    if not 2<=len(x)<=112 or not HAN.search(x):
        return False
    try:
        active=activity(checked(pcm))
    except (ValueError,TypeError,BufferError):
        return False
    dangling=any(m.end()==len(x) for m in BROKEN.finditer(x))
    return (active>=38 and (active>=15.5*len(x)+12 or
            (dangling and active>=8.5*len(x)+5) or
            (active>=10*len(x)+8 and bool(re.search('[一-鿿][。！？][一-鿿]',text)))))


CRITICAL=re.compile(
    r'[a-zA-Z0-9%％]+|[零〇二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟廿半]+|'
    r'一(?!下|起|直|定|样|些|般|种|点儿?|会儿|切|边|致|开始|旦|面|向)|'
    r'不|没|未|否|别|勿|无|莫|并非|但凡|并且|如果|只要|除非|否则|才能|至少|至多|不得|'
    r'务必|必须|禁止|不能|拒绝|允许|同意|取消|已经|尚未|申请|批准|撤回|开启|关闭|关掉|打开|'
    r'修改|提交|发送|转给|转发|发给|发往|通知|签署|撤销|更正|说错|口误|改成|改为|'
    r'他|她|您|我|你|咱|[小老阿][赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦何吕张孔曹许严华金魏陶姜谢邹苏潘范马高林胡黄郭罗梁宋唐徐刘曾彭萧肖程]|'
    r'先生|女士|老师|经理|医师|医生|教授|主任|师傅|同学|总监|同事|警官|律师|手机号|姓名|名字|姓氏|'
    r'今天|明天|昨天|后天|本周|周末|下周|上午|下午|晚上|中午|凌晨|元钱|人民币|美元|美金|价格|地址|'
    r'分之|多倍|增加|减少|限额|最少|最多|仅限|只限|不要|禁止|疑问|同名|名为')
NAME_BEFORE=re.compile('名叫|名字|叫做|叫|姓|人名|名为|联系人|转交|交给|送给|麻烦|安排|邀请|联系|请|寄给')
NAME_AFTER=re.compile('先生|女士|老师|经理|医生|教授|主任|师傅|同学|总监|同事|警官|律师|工|姐|哥')
NOISE=re.compile('点赞|字幕|订阅|关注|下期再见|再见|拜拜|欢迎收看|谢谢观看|谢谢大家|感谢收听|多谢收看|(.{1,7})\1\1')
SOFT=re.compile(r'[\s，、,]*')
FILLERS='嗯啊呃哦咦呀嘛吧哈呢啦喔哎唉唔的了'


def candidates(x,view,loss):
    """Enumerate local insertions bracketed by exact surviving islands.

    The neighboring damaged syllable may be replaced only for a known
    interruption. Other disagreements elsewhere in the turn cannot propagate.
    """
    if not 1<=len(view)<=180 or not VALID.fullmatch(view) or LITERAL.search(view):
        return {}
    y=clean(view)
    if (x==y or len(y)>128 or len(y)-len(x)>18 or
            SequenceMatcher(None,x,y,autojunk=False).ratio()<.37 and not y.startswith(x)):
        return {}
    pos=[m.start() for m in GLYPH.finditer(view)]
    blocks=[b for b in SequenceMatcher(None,x,y,autojunk=False).get_matching_blocks() if b.size]
    proposals={}
    for idx,(a,b,n) in enumerate(blocks):
        i,u=a+n,b+n
        # One or two accidental matches inside a longer drop are possible.
        ends=list(blocks[idx+1:idx+4]) if loss!='tail' else []
        if loss!='internal':
            ends.append((len(x),len(y),0))
        for j,v,m in ends:
            tail=not m
            width=v-u
            delta=width-(j-i)
            if (not 1<=delta<=(14 if loss else 6) or not 0<=j-i<=(3 if loss else 0)
                    or width>16 or (tail and n<(2 if loss else 5))
                    or (not tail and n+m<(3 if loss else 6)) or (not loss and not tail and min(n,m)<2)):
                continue
            if not tail and (min(n,m)<2 and n+m<5):
                continue
            left=x[i-min(n,4):i]
            right=x[j:j+min(m,4)]
            seam=left+x[i:j]+right
            if x.find(seam)!=x.rfind(seam):
                continue
            word=y[u:v]
            if not HAN.fullmatch(word) or not word.strip(FILLERS):
                continue
            if x[:i].endswith(word) or x[j:].startswith(word):
                continue
            raw=view[pos[u-1]+1:pos[v] if not tail else pos[-1]+1]
            if SOFT.sub('',raw)!=word:
                continue
            target=x[:i]+word+x[j:]
            if NOISE.search(target):
                continue
            # With only the left anchor, never extrapolate another sentence.
            # Reject a divergent turn even for a simulated packet loss.
            if (tail and u!=i and n<4) or (not loss and target!=y):
                continue
            if target!=y and SequenceMatcher(None,target,y,autojunk=False).ratio()<.82:
                continue
            rank=(target==y,j==i,min(n,5)+min(m,5),-delta)
            if target not in proposals or proposals[target][0]<rank:
                proposals[target]=(rank,i,j,word)
    return proposals


def protected(x,y,i,j,word):
    if CRITICAL.findall(x)!=CRITICAL.findall(y) or LITERAL.search(y):
        return True
    if (NAME_BEFORE.search(x[max(0,i-3):i]) or NAME_AFTER.match(x[j:j+4])
            or NAME_BEFORE.search(word) or NAME_AFTER.search(word)):
        return True
    if not HAN.fullmatch(x[i:j]+word):
        return True
    if re.search('[0-9a-zA-Z%％零〇二三四五六七八九十百千万亿两]',x[max(0,i-1):j+1]):
        return True
    if re.search('一点(?:钟|半|整|钱|元|公斤|克|分|多)|第一|唯一|之一|同一',word):
        return True
    return False


def patch(text,pcm,packet,loss=None):
    """Never return a partial packet or an uncorroborated continuation."""
    raw=checked(pcm)
    if (loss not in (None,'internal','tail') or not isinstance(packet,dict)
            or packet.get('id')!=signature(raw) or type(packet.get('heard')) not in (list,tuple)
            or len(packet['heard'])!=3 or any(type(v)!=str for v in packet['heard'])):
        return text,dict(staleAudio=1)
    if (not isinstance(text,str) or not 2<=len(text)<=160 or not VALID.fullmatch(text)
            or LITERAL.search(text) or NOISE.search(text)):
        return text,dict(protected=1)
    x=clean(text)
    if not 2<=len(x)<=112 or not HAN.search(x):
        return text,dict(protected=1)
    active=activity(raw)
    if active<max(10,2*len(x)):
        return text,dict(silent=1)
    support=Counter()
    options={}
    for heard in packet['heard']:
        local=candidates(x,heard,loss)
        support.update(local.keys())
        for target,proposal in local.items():
            if target not in options or options[target][0]<proposal[0]:
                options[target]=proposal
    ranked=sorted(((votes,sum(clean(h)==y for h in packet['heard']),y)
                   for y,votes in support.items() if votes>=2),reverse=True)
    if not ranked or len(ranked)>1 and ranked[0][:2]==ranked[1][:2]:
        return text,dict(disagreement=1)
    votes,whole,y=ranked[0]
    (_,pure,anchors,_),i,j,word=options[y]
    if active<max(12,2*len(y)):
        return text,dict(silent=1)
    offsets=[m.start() for m in GLYPH.finditer(text)]
    a=offsets[i-1]+1
    b=offsets[j] if j<len(x) else offsets[-1]+1
    if not HAN.fullmatch(x[i:j]+word) or SOFT.sub('',text[a:b])!=x[i:j]:
        return text,dict(protected=1)
    out=text[:a]+word+text[b:]
    if (protected(x,y,i,j,word) or (votes<3 and (anchors<4 or j-i>1 or len(y)-len(x)>9))
            or (not loss and (not pure or whole<2 or not all(clean(v)==y for v in packet['heard'][1:])))):
        return text,dict(suggestion=out,manual=1)
    return out,dict(accepted=1,added=len(y)-len(x),agreement=votes,
                    multi=int(len(y)-len(x)>=2),tail=int(j==len(x)))


def _fallback(editor,text,terms,context):
    if terms:
        return editor.analyze(text,terms=terms)
    if context:
        return editor.analyze(text,context=context[-160:])
    return editor.analyze(text)


def reconcile(editor,text,pcm,packet,*,loss=None,terms=(),full=False,context=''):
    """Replay an already generated packet; used for paired score comparisons."""
    if terms or not (loss or full or needs_review(text,pcm)):
        return _fallback(editor,text,terms,context)
    if LITERAL.search(text):
        return text,dict(protected=1)
    updated,trace=patch(text,pcm,packet,loss)
    trace['review']=1
    if updated==text and not any(trace.get(k) for k in ('staleAudio','silent','protected','manual')):
        out,stats=_fallback(editor,text,terms,context)
        return out,{**stats,**trace}
    return updated,trace


def repair(editor,text,pcm,recognizer,*,loss=None,terms=(),full=False,context='',_initial=None):
    """Optional review of a short turn. Pass only the original intact PCM."""
    if loss not in (None,'internal','tail'):
        raise ValueError('Unknown interruption flag')
    if terms or not (loss or full or needs_review(text,pcm)):
        return _fallback(editor,text,terms,context)
    raw=checked(pcm)
    if activity(raw)<10 or LITERAL.search(text):
        return text,dict(protected=1)
    packet=review(recognizer,raw,initial=_initial)
    return reconcile(editor,text,raw,packet,loss=loss,full=full,context=context)


def read_pcm(file):
    """Strict local WAV input. Decode to 16 kHz mono without writing files."""
    import soundfile as sf
    path=Path(file)
    if path.suffix.lower()!='.wav' or path.is_symlink() or not path.is_file():
        raise ValueError('Expected a regular WAV file')
    with path.open('rb') as stream:
        stat=os.fstat(stream.fileno())
        if not 44<=stat.st_size<=256*1024*1024:
            raise ValueError('Invalid WAV size')
        head=stream.read(12)
        if head[:4] not in (b'RIFF',b'RF64') or head[8:]!=b'WAVE':
            raise ValueError('Invalid WAV header')
        if head[:4]==b'RIFF' and int.from_bytes(head[4:8],'little')+8>stat.st_size:
            raise ValueError('Incomplete WAV file')
        stream.seek(0)
        parts=[]
        with sf.SoundFile(stream) as src:
            rate=src.samplerate
            if (src.format not in ('WAV','WAVEX','RF64') or src.channels not in (1,2)
                    or not 8000<=rate<=96000 or not .30<=src.frames/rate<=300):
                raise ValueError('Expected 0.3–300 s of mono/stereo WAV')
            count=0
            for block in src.blocks(blocksize=rate,dtype='float32',always_2d=True):
                count+=len(block)
                x=block.mean(1,dtype=np.float64)
                if not np.isfinite(x).all() or count>rate*300:
                    raise ValueError('Invalid audio samples')
                if rate!=RATE:
                    n=round(len(x)*RATE/rate)
                    if n==0:
                        continue
                    if rate>RATE:
                        edges=np.linspace(0,len(x),n+1)
                        acc=np.interp(edges,np.arange(len(x)+1),np.r_[0,np.cumsum(x)])
                        x=np.diff(acc)*n/len(x)
                    else:
                        x=np.interp(np.arange(n)*rate/RATE,np.arange(len(x)),x)
                parts.append(np.clip(np.rint(x*32768),-32768,32767).astype('<i2').tobytes())
            if count!=src.frames:
                raise ValueError('Incomplete WAV audio')
        if os.fstat(stream.fileno()).st_mtime_ns!=stat.st_mtime_ns:
            raise ValueError('WAV changed while reading')
    return b''.join(parts)


def ranges(pcm):
    """Partition without overlap at a quiet boundary, never dropping frames."""
    samples=np.frombuffer(pcm,dtype='<i2')
    cursor=0
    while len(samples)-cursor>19*RATE:
        lo=cursor+10*RATE
        energies=samples[lo:cursor+17*RATE].reshape(-1,320).astype(np.float32).std(axis=1)
        smooth=np.convolve(energies,np.ones(10),'valid')
        center=(np.arange(len(smooth))+5)/50
        boundary=lo+(int(np.argmin((smooth+1)*(1+.08*abs(center-4))))+5)*320
        yield cursor*2,boundary*2
        cursor=boundary
    yield cursor*2,len(pcm)


def transcribe(editor,file,recognizer,progress=None,*,full=False,terms=()):
    """Return (raw transcript, faithful result, aggregate trace) for one WAV."""
    pcm=read_pcm(file)
    sections=list(ranges(pcm))
    source,output=[],[]
    stats=Counter()
    for i,(a,b) in enumerate(sections,1):
        if progress:
            progress(i,len(sections))
        raw=pcm[a:b]
        if activity(raw)<8:
            continue
        text=recognizer.decode(raw)
        if not text:
            continue
        result,trace=repair(editor,text,raw,recognizer,full=full,terms=terms,
                            context='\n'.join(source)[-160:],_initial=text)
        source.append(text)
        output.append(result)
        stats.update({k:v for k,v in trace.items() if type(v) in (int,bool)})
    if not source:
        raise ValueError('No recognized speech in WAV')
    return '\n'.join(source),'\n'.join(output),dict(stats,segments=len(source))


if __name__=='__main__' and sys.argv[1:2]==['--asr']:
    _worker(*sys.argv[2:])
