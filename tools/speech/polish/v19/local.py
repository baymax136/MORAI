"""MORAI-Polish 1.9 offline console and UTF-8 line protocol for the preview.

The frontend owns the selected WAV and its draft. This process never writes
either one. Replay keeps just the most recent file path, hashes and timings.
"""
import argparse
import hashlib
from contextlib import closing
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import sys
from time import perf_counter
import unicodedata


HOME=Path(__file__).resolve().parent
MODES=('faithful','explicit','cleanup','tidy')
LOSSES=('auto','internal','tail','redo')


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
    from polish19 import term_change
    return term_change(text,result,terms)


class Turn:
    """A single request, including only user context and preceding turns from this WAV."""
    def __init__(self,session,mode,context,terms):
        self.session=session
        self.mode,self.context,self.terms=mode,context,terms

    def analyze(self,text,*,context='',terms=()):
        session=self.session
        terms=terms or self.terms
        if self.mode=='cleanup':
            from audio19 import clean_preview
            result=clean_preview(session.editor,text)
            stats={'fillerPreview':int(result!=text)}
        elif self.mode=='explicit':
            result,stats=session.revise(session.editor,text)
        elif self.mode=='tidy':
            if session.tidy is None:
                from document17 import Editor as Document
                session.tidy=Document(session.folder,threads=session.editor.threads,
                                      backend=session.args.backend,faithful=False)
                session.tidy.semantic=session.editor.semantic
            result,stats=session.tidy.analyze(text,terms=terms or None)
        else:
            prior='\n'.join(c for c in (self.context,context) if c)[-384:]
            result,stats=session.editor.analyze(text,context=prior,terms=terms)
        if changed_terms(text,result,terms):
            return text,dict(keepTerm=1)
        return result,stats


def playback_key(pcm):
    """Bind the entire decoded file to the preview, including all segments.
    The short-window ASR packet signature has a separate 24 s size limit.
    """
    if type(pcm) is not bytes or len(pcm)%2 or not 32000*.30<=len(pcm)<=32000*300:
        raise ValueError('Invalid playback length')
    key=hashlib.sha256(b'morai19:preview:16000:1:s16le:')
    key.update(pcm)
    return key.hexdigest()


def selection_key(draft,verified,context,terms):
    data=json.dumps([draft,verified,context,terms],ensure_ascii=False,separators=(',',':'))
    return hashlib.sha256(data.encode('utf8')).hexdigest()


class Session:
    def __init__(self,args):
        self.args=args
        root=args.model.resolve()
        folder=root/'model' if (root/'model/generator.json').is_file() else root
        if root.name=='model' and (root.parent/'polish19.py').is_file():
            root=root.parent
        runtime=args.runtime or root/'runtime'
        if not args.runtime and not runtime.is_dir():
            runtime=root.parent/'morai-polish/runtime'
        # python311._pth can disable automatic import of the script directory.
        sys.path[:0]=[str(root),str(folder),str(runtime.resolve()),str(HOME)]
        from polish19 import Editor
        from polish19 import revise
        self.folder=folder
        self.sayit=args.sayit or root.parent/'sayit'
        self.binpath=args.asr_bin or self.sayit/'runtime-2.2.1'
        self.editor=Editor(folder,threads=args.threads,backend=args.backend,faithful=True)
        self.revise=revise
        self.tidy=None
        self.recognizer=None
        self.playback=None
        self.selection=None

    @property
    def device(self):
        return self.editor.semantic.provider.device

    def start(self):
        self.editor.warm()
        self.editor.semantic.load()
        self.editor.analyze('请查看本次会议的记录。')

    def close(self):
        self.playback=None
        self.selection=None
        rec,self.recognizer=self.recognizer,None
        if rec is not None:
            rec.close()

    def asr(self):
        if self.recognizer is None:
            from audio19 import Recognizer
            self.recognizer=Recognizer(self.binpath,self.sayit)
        return self.recognizer

    def from_wave(self,turn,text,file,loss,full,progress,*,verified_pcm=None):
        import audio19
        from audio18 import MAX_PCM,review
        path=Path(file)
        check(path.suffix.lower()=='.wav' and path.is_file() and not path.is_symlink(),
              'wav','请选择本机 WAV 文件。')
        # Use exactly the bytes which passed the replay identity check.
        pcm=audio19.read_pcm(path) if verified_pcm is None else verified_pcm
        if not text.strip() or loss=='redo':
            check(loss in (None,'redo'),'loss','局部补漏需要原始稿件。')
            draft,out,stats=audio19.transcribe_pcm(self.editor,pcm,self.asr(),progress,full=full,
                                                    terms=turn.terms,context=turn.context)
            if changed_terms(draft,out,turn.terms):
                out,stats=draft,dict(keepTerm=1)
        else:
            check(turn.mode=='faithful','mode','原声补漏请使用保真模式。')
            check('\n' not in text and len(text)<=160 and len(normalized(text))>=2,
                  'interval','请选择与原声对应的单句初稿，最多 160 个字符。')
            check(len(pcm)<=MAX_PCM,'interval','短句补漏仅支持最长 24 秒的完整原声。')
            if progress:
                progress(1,1)
            draft=text
            rec=self.asr()
            heard=rec.decode(pcm)
            check(audio19.matched(text,heard),'mismatch','录音与初稿不匹配，已保留原稿。')
            packet=review(rec,pcm,initial=heard)
            mark=None if loss=='auto' else loss
            out,stats=audio19.repair(self.editor,text,pcm,rec,loss=mark,terms=turn.terms,
                                      full=full,context=turn.context,packet=packet)
            stats=dict(stats,segments=1,times=[[0,len(pcm)//32]])
            if 'reviewMs' in stats:
                stats['markers']=[audio19.marker(1,0,stats,turn.terms)]
        # Keep no recording or waveform in the session. Replay checks the file again.
        if self.args.preview:
            self.playback=(path,playback_key(pcm))
        return draft,out,stats

    def excerpt(self,payload):
        """Bounded in-memory playback for the most recent local preview only."""
        import wave,io,base64
        from audio18 import read_pcm
        check(self.args.preview and self.playback,'audio','请重新选择原声。')
        path,key=self.playback
        start,end=payload.get('startMs'),payload.get('endMs')
        check(type(start)==type(end)==int and 0<=start<end and end-start<=24000,'audio','请重新选择片段。')
        pcm=read_pcm(path)
        check(playback_key(pcm)==key and end*32<=len(pcm)+31,'audio','录音已变化，请重新选择。')
        slow=payload.get('slow',False)
        check(type(slow)==bool,'audio','请检查播放速度。')
        channel=payload.get('channel',0)
        check(type(channel)==int and channel in (0,1,2),'audio','请检查播放声道。')
        if channel:
            # Only the exact interval selected by the previous verified
            # request may be re-separated. Never accept client-supplied audio.
            meta=self.selection[1] if self.selection else {}
            allowed=any(mark.get('isolateMs')==[start,end] for mark in meta.get('markers',[]))
            check(allowed and 160<=end-start<=7000,'audio','请选择已核验的重叠语音。')
            part=self.editor.separate(pcm[32*start:32*end])[channel-1].tobytes()
        else:
            part=pcm[32*max(0,start-800):32*(end+900)]
        if slow and len(part)>=2048:
            from tempo19 import elongate
            import numpy as np
            part=elongate(np.frombuffer(part,'<i2'),.75,256).tobytes()
        with io.BytesIO() as buf:
            with wave.open(buf,'wb') as out:
                out.setparams((1,2,16000,0,'NONE',''))
                out.writeframes(part)
            return dict(audio=base64.b64encode(buf.getvalue()).decode('ascii'))

    def request(self,payload,progress=None):
        start=perf_counter()
        if isinstance(payload,str):
            payload={'draft':payload}
        check(isinstance(payload,dict))
        if payload.get('operation')=='excerpt':
            return self.excerpt(payload)
        operation=payload.get('operation')
        check(operation in (None,'restyle'))
        if operation!='restyle':
            self.playback=None
            self.selection=None
        args=self.args
        mode=payload.get('mode')
        if mode is None:
            mode='explicit' if payload.get('explicit') is True else (
                'tidy' if payload.get('verbatim') is False else args.mode)
        check(mode in MODES,'mode','可选择 faithful、explicit、cleanup 或 tidy。')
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
        turn=Turn(self,mode,context[-384:],terms)
        replay=operation=='restyle'
        checked_text=None
        verified_pcm=None
        if replay:
            from audio18 import read_pcm
            checked_text=payload.get('verified')
            check(self.args.preview and self.playback and self.selection and isinstance(checked_text,str)
                  and not wave and loss is None,'audio','请重新导入原声。')
            digest,previous,used_loss,deep=self.selection
            # A deliberate settings change can reuse the verified file, never
            # its old text decision. Bind the previous options to the same
            # immutable draft and require a complete second recognition.
            basis=payload.get('previousOptions')
            prior,words=context,terms
            if basis is not None:
                check(isinstance(basis,dict) and isinstance(basis.get('context'),str)
                      and isinstance(basis.get('terms'),list))
                prior,words=basis['context'],word_list(basis['terms'])
            check(digest==selection_key(original,checked_text,prior,words),
                  'mismatch','初稿已经变化，请重新导入原声。')
            path,key=self.playback
            try:
                verified_pcm=read_pcm(path)
                valid=playback_key(verified_pcm)==key
            except (OSError,ValueError,RuntimeError):
                valid=False
            check(valid,'audio','录音已变化，请重新选择。')
            if deep==full and prior==context and words==terms:
                out,stats=checked_text,dict(previous)
            else:
                # Re-read the same checked file, retaining the left pane exactly.
                wave=path
                loss=used_loss or 'redo'
        if wave:
            check(isinstance(wave,(str,Path)),'wav','请检查录音路径。')
            try:
                reader=Turn(self,'faithful',context[-384:],terms) if replay else turn
                text,out,stats=self.from_wave(reader,text,wave,loss,full,progress,verified_pcm=verified_pcm)
            except RequestError:
                raise
            except (ValueError,RuntimeError,ImportError,OSError) as exc:
                self.close()
                raise RequestError('wav','请检查 WAV 格式、完整性及本地识别器。') from exc
        elif not replay:
            out,stats=turn.analyze(text)
        has_audio=bool(wave or replay)
        left=original if loss=='redo' and original.strip() else text
        if has_audio:
            checked_text=out
            if self.args.preview:
                self.selection=(selection_key(left,out,context,terms),dict(stats),
                                loss if wave else used_loss,full)
            if turn.mode!='faithful':
                out,trace=turn.analyze(checked_text)
                from audio19 import allow_revision
                if turn.mode=='explicit' and not allow_revision(stats,trace):
                    out,trace=checked_text,dict(keepSpeaker=1)
                stats.update(trace)
                if changed_terms(left,out,terms):
                    out,stats=checked_text,dict(stats,keepTerm=1)
        values={k:int(v) for k,v in stats.items() if isinstance(v,(bool,int))}
        recovered=(values.get('added',0) if values.get('accepted') else 0) if has_audio else values.get('textCharacters',0)
        # Redo re-recognizes the whole waveform but the preview keeps the
        # supplied source in the left pane for independent undo operations.
        reply=dict(draft=text,text=out,device=self.device,mode=mode,loss=loss or '',
                   ms=round(1000*(perf_counter()-start)),spans=spans(left,out),
                   generated=values.get('generated',0),recovered=recovered,
                   fallback=sum(v for k,v in values.items() if k.lower().endswith('fallback')),
                   manual=values.get('manual',0),review=values.get('review',0),
                   accepted=values.get('accepted',0),markers=stats.get('markers',[]),times=stats.get('times',[]),
                   spoken=values.get('spokenLanguage',0),version='1.9',
                   disputed=values.get('disputedIntent',0),
                   asrBackend=self.recognizer.backend if has_audio and self.recognizer else '',stats=values)
        if has_audio and self.args.preview:
            reply.update(verified=checked_text,deep=full)
        # A single revision can change the first sentence and remove a cue
        # several sentences later. Undoing just one diff could reverse intent.
        # Keep the acoustic stage intact until its own changes are reviewed.
        if self.args.preview and mode=='explicit':
            basis=checked_text if has_audio else left
            if basis!=out:
                reply.update(revisionBase=basis,baseSpans=spans(left,basis))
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
    parser=argparse.ArgumentParser(description='MORAI-Polish 1.9 本地听写与复听')
    parser.add_argument('--model',type=Path,default=HOME,help='交付目录或平铺模型目录')
    parser.add_argument('--runtime',type=Path,help='本地 Python 推理依赖目录')
    parser.add_argument('--sayit',type=Path,help='本地 Qwen3-ASR 模型目录')
    parser.add_argument('--asr-bin',type=Path,help='包含 target/release 的本地运行时目录')
    parser.add_argument('--backend',choices=('auto','cpu','cuda'),default='auto',help='文字纠错后端')
    parser.add_argument('--threads',type=int,default=4)
    parser.add_argument('--draft',help='原始稿件。无音频时也可用标准输入')
    parser.add_argument('--wav',type=Path,help='本机 WAV 文件')
    parser.add_argument('--loss',choices=LOSSES,help='自动定位、中间断流、结尾截断或整段重转')
    parser.add_argument('--full',action='store_true',help='深度复听弱音区，较慢')
    parser.add_argument('--context',default='',help='本次请求的前文，最多采用末尾 384 字')
    parser.add_argument('--terms',default='',help='保护词，逗号分隔或 JSON 字符串列表')
    parser.add_argument('--term',action='append',default=[],help='单个保护词，可重复')
    style=parser.add_mutually_exclusive_group()
    style.add_argument('--mode',choices=MODES,default='faithful')
    style.add_argument('--explicit',action='store_const',dest='mode',const='explicit')
    style.add_argument('--cleanup',action='store_const',dest='mode',const='cleanup')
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
                    print('MORAI-Polish 1.9 · 粘贴听写稿，空行开始整理，直接回车退出。',file=sys.stderr)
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
