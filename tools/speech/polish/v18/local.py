"""MORAI-Polish 1.8 offline console and UTF-8 line protocol for the preview.

The frontend owns the selected WAV and its draft. This process never writes
either one. Only the model and isolated ASR session persist across requests.
"""
import argparse
from contextlib import closing
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import sys
from time import perf_counter
import unicodedata


HOME=Path(__file__).resolve().parent
MODES=('faithful','explicit','tidy')
LOSSES=('internal','tail','redo')


class RequestError(ValueError):
    def __init__(self,code,message):
        super().__init__(message)
        self.code=code


def check(value,code='request',message='请检查请求格式。'):
    if not value:
        raise RequestError(code,message)


def emit(value):
    # Keep the protocol independent of PowerShell's active code page.
    raw=json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False)
    sys.stdout.buffer.write((raw+'\n').encode('utf8'))
    sys.stdout.buffer.flush()


def normalized(text):
    return re.sub(r'[\W_]+','',unicodedata.normalize('NFKC',text).casefold())


def spans(before,after):
    """Return source range and output start/length in .NET UTF-16 units."""
    if before==after:
        return []

    def offsets(text):
        result=[0]
        for c in text:
            result.append(result[-1]+1+int(ord(c)>65535))
        return result

    src,dst=offsets(before),offsets(after)
    matcher=SequenceMatcher(None,before,after,autojunk=max(len(before),len(after))>4000)
    return [[src[i],src[j],dst[a],dst[b]-dst[a]]
            for op,i,j,a,b in matcher.get_opcodes() if op!='equal']


def word_list(items):
    if not items:
        return ()
    if isinstance(items,str):
        value=items.strip()
        if value.startswith('['):
            value=json.loads(value)
        else:
            value=re.split(r'[,，;；\r\n]+',value)
        items=value
    check(isinstance(items,(tuple,list)) and all(isinstance(x,str) for x in items),
          'terms','保护词应为字符串列表。')
    return tuple(dict.fromkeys(x.strip() for x in items if x.strip()))


def changed_terms(text,result,terms):
    if text==result or not terms:
        return False
    rx=re.compile('|'.join(map(re.escape,sorted(terms,key=len,reverse=True))))
    return rx.findall(text)!=rx.findall(result)


class Turn:
    """A single request, including only user context and preceding turns from this WAV."""
    def __init__(self,session,mode,context,terms):
        self.session=session
        self.mode,self.context,self.terms=mode,context,terms

    def analyze(self,text,*,context='',terms=()):
        session=self.session
        terms=terms or self.terms
        if self.mode=='explicit':
            result,stats=session.revise(session.editor,text)
        elif self.mode=='tidy':
            if session.tidy is None:
                from document17 import Editor as Document
                session.tidy=Document(session.folder,threads=session.editor.threads,
                                      backend=session.args.backend,faithful=False)
                session.tidy.semantic=session.editor.semantic
            result,stats=session.tidy.analyze(text,terms=terms or None)
        else:
            prior='\n'.join(c for c in (self.context,context) if c)[-160:]
            if terms:
                result,stats=session.editor.analyze(text,terms=terms)
            elif prior:
                result,stats=session.editor.analyze(text,context=prior)
            else:
                result,stats=session.editor.analyze(text)
        if changed_terms(text,result,terms):
            return text,dict(keepTerm=1)
        return result,stats


class Session:
    def __init__(self,args):
        self.args=args
        root=args.model.resolve()
        folder=root/'model' if (root/'model/generator.json').is_file() else root
        if root.name=='model' and (root.parent/'polish18.py').is_file():
            root=root.parent
        runtime=args.runtime or root/'runtime'
        if not args.runtime and not runtime.is_dir():
            runtime=root.parent/'morai-polish/runtime'
        # python311._pth can disable automatic import of the script directory.
        sys.path[:0]=[str(root),str(folder),str(runtime.resolve()),str(HOME)]
        from polish18 import Editor
        from delivery18 import revise
        self.folder=folder
        self.sayit=args.sayit or root.parent/'sayit'
        self.binpath=args.asr_bin or self.sayit/'runtime-2.2.1'
        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True)
        self.revise=revise
        self.tidy=None
        self.recognizer=None

    @property
    def device(self):
        return self.editor.semantic.provider.device

    def start(self):
        self.editor.warm()
        self.editor.semantic.load()
        self.editor.analyze('请查看本次会议的记录。')

    def close(self):
        rec,self.recognizer=self.recognizer,None
        if rec is not None:
            rec.close()

    def asr(self):
        if self.recognizer is None:
            from audio18 import Recognizer
            self.recognizer=Recognizer(self.binpath,self.sayit)
        return self.recognizer

    def from_wave(self,turn,text,file,loss,full,progress):
        import audio18
        path=Path(file)
        check(path.suffix.lower()=='.wav' and path.is_file() and not path.is_symlink(),
              'wav','请选择本机 WAV 文件。')
        if not text.strip() or loss=='redo':
            return audio18.transcribe(turn,path,self.asr(),progress,full=full,terms=turn.terms)
        check(turn.mode=='faithful','mode','已有稿件的复听补漏需要默认保真模式。')
        check('\n' not in text and len(text)<=160 and len(normalized(text))>=2,
              'interval','请选择与原声对应的单句初稿，最多 160 个字符。')
        pcm=audio18.read_pcm(path)
        check(len(pcm)<=audio18.MAX_PCM,'interval','短句补漏仅支持最长 24 秒的完整原声。')
        if progress:
            progress(1,1)
        rec=self.asr()
        # This first decode also serves as the original-speed member of the
        # review packet. Neither the supplied draft nor its file path enters ASR.
        heard=rec.decode(pcm)
        match=SequenceMatcher(None,normalized(text),normalized(heard),autojunk=False)
        check(match.ratio()>=.45,'mismatch','录音与初稿不匹配，已保留原稿。')
        result,stats=audio18.repair(turn,text,pcm,rec,loss=loss,terms=turn.terms,full=full,_initial=heard)
        # An existing user draft is authoritative. A fallback text-only edit
        # or an unconfirmed alternative must never replace it during review.
        if not stats.get('accepted'):
            result=text
        return text,result,stats

    def request(self,payload,progress=None):
        start=perf_counter()
        if isinstance(payload,str):
            payload={'draft':payload}
        check(isinstance(payload,dict))
        args=self.args
        mode=payload.get('mode')
        if mode is None:
            mode='explicit' if payload.get('explicit') is True else (
                'tidy' if payload.get('verbatim') is False else args.mode)
        check(mode in MODES,'mode','可选择 faithful、explicit 或 tidy。')
        text=payload.get('draft',payload.get('text',args.draft or ''))
        context=payload.get('context',args.context) or ''
        check(isinstance(text,str) and isinstance(context,str))
        text=text.replace('\r\n','\n').replace('\r','\n')
        text.encode('utf8')
        context.encode('utf8')
        original=text
        terms=word_list(payload.get('terms',args.terms))
        wave=payload.get('wave') or payload.get('wav') or args.wav
        loss=payload.get('loss',args.loss) or None
        full=payload.get('full',args.full)
        check(loss is None or loss in LOSSES,'loss','未知的中断类型。')
        check(not loss or wave,'wav','请提供对应的完整 WAV。')
        check(isinstance(full,bool))
        turn=Turn(self,mode,context[-160:],terms)
        if wave:
            check(isinstance(wave,(str,Path)),'wav','请检查录音路径。')
            try:
                text,out,stats=self.from_wave(turn,text,wave,loss,full,progress)
            except RequestError:
                raise
            except (ValueError,RuntimeError,ImportError,OSError) as exc:
                self.close()
                raise RequestError('wav','请检查 WAV 格式、完整性及本地识别器。') from exc
        else:
            out,stats=turn.analyze(text)
        values={k:int(v) for k,v in stats.items() if isinstance(v,(bool,int))}
        recovered=values.get('added',0) if wave else values.get('textCharacters',0)
        # Redo re-recognizes the whole waveform but the preview keeps the
        # supplied source in the left pane for independent undo operations.
        left=original if loss=='redo' and original.strip() else text
        reply=dict(draft=text,text=out,device=self.device,mode=mode,loss=loss or '',
                   ms=round(1000*(perf_counter()-start)),spans=spans(left,out),
                   generated=values.get('generated',0),recovered=recovered,
                   fallback=sum(v for k,v in values.items() if k.lower().endswith('fallback')),
                   manual=values.get('manual',0),review=values.get('review',0),
                   accepted=values.get('accepted',0),suggestion=stats.get('suggestion',''),
                   asrBackend=self.recognizer.backend if wave and self.recognizer else '',stats=values)
        if loss=='redo':
            reply['original']=original
        if 'id' in payload and type(payload['id']) in (int,str):
            reply['id']=payload['id']
        return reply


def failure(exc):
    if isinstance(exc,RequestError):
        return dict(error=True,code=exc.code,message=str(exc))
    if isinstance(exc,(ValueError,TypeError,KeyError,UnicodeError)):
        return dict(error=True,code='request',message='请检查输入的文字和 JSON 格式。')
    return dict(error=True,code='runtime',message='本机推理失败，请检查模型、运行环境和设备。')


def serve(session,preview):
    if preview:
        session.start()
        emit(dict(ready=True,device=session.device))
    progress=(lambda i,n:emit(dict(progress=i,count=n))) if preview else None
    for line in sys.stdin.buffer:
        payload=None
        try:
            payload=json.loads(line)
            emit(session.request(payload,progress))
        except Exception as exc:
            # Isolate malformed requests and keep the process usable. Avoid
            # echoing user drafts, file paths and native exception details.
            reply=failure(exc)
            if isinstance(payload,dict) and type(payload.get('id')) in (int,str):
                reply['id']=payload['id']
            emit(reply)


def main():
    parser=argparse.ArgumentParser(description='MORAI-Polish 1.8 本地听写与复听')
    parser.add_argument('--model',type=Path,default=HOME,help='交付目录或平铺模型目录')
    parser.add_argument('--runtime',type=Path,help='本地 Python 推理依赖目录')
    parser.add_argument('--sayit',type=Path,help='本地 Qwen3-ASR 模型目录')
    parser.add_argument('--asr-bin',type=Path,help='包含 target/release 的本地运行时目录')
    parser.add_argument('--backend',choices=('auto','cpu','cuda'),default='auto',help='文字纠错后端')
    parser.add_argument('--threads',type=int,default=4)
    parser.add_argument('--draft',help='原始稿件。无音频时也可用标准输入')
    parser.add_argument('--wav',type=Path,help='本机 WAV 文件')
    parser.add_argument('--loss',choices=LOSSES,help='中间断流、结尾截断或整段重转')
    parser.add_argument('--full',action='store_true',help='请求逐段复听')
    parser.add_argument('--context',default='',help='本次请求的前文，最多采用末尾 160 字')
    parser.add_argument('--terms',default='',help='保护词，逗号分隔或 JSON 字符串列表')
    parser.add_argument('--term',action='append',default=[],help='单个保护词，可重复')
    style=parser.add_mutually_exclusive_group()
    style.add_argument('--mode',choices=MODES,default='faithful')
    style.add_argument('--explicit',action='store_const',dest='mode',const='explicit')
    style.add_argument('--tidy',action='store_const',dest='mode',const='tidy')
    fmt=parser.add_mutually_exclusive_group()
    fmt.add_argument('--json',action='store_true',help='单个 JSON 输出')
    fmt.add_argument('--jsonl',action='store_true',help='每行一个 JSON 请求，返回一行 JSON')
    fmt.add_argument('--preview',action='store_true',help='桌面预览进程协议')
    args=parser.parse_args()
    try:
        check(args.threads>=1,'threads','线程数应为正整数。')
        args.terms=word_list(args.terms)+tuple(args.term)
        with closing(Session(args)) as session:
            if args.preview or args.jsonl:
                return serve(session,args.preview)
            payload={}
            if args.draft is None and not args.wav:
                if sys.stdin.isatty():
                    print('MORAI-Polish 1.8 · 粘贴听写稿，空行开始整理，直接回车退出。',file=sys.stderr)
                    while True:
                        lines=[]
                        while line:=input():
                            lines.append(line)
                        if not lines:
                            return
                        reply=session.request('\n'.join(lines))
                        if args.json:
                            emit(reply)
                        else:
                            print(reply['text'])
                else:
                    text=sys.stdin.buffer.read().decode('utf-8-sig').rstrip('\r\n')
                    payload=json.loads(text) if args.json and text.lstrip().startswith('{') else text
            reply=session.request(payload)
            if args.json:
                emit(reply)
            else:
                sys.stdout.buffer.write((reply['text']+'\n').encode('utf8'))
    except Exception as exc:
        reply=failure(exc)
        if args.preview or args.jsonl or args.json:
            emit(reply)
        else:
            print(reply['message'],file=sys.stderr)
        return 1


if __name__=='__main__':
    raise SystemExit(main())
