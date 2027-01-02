"""MORAI Voice 3.0. UTF-8 line protocol over inherited anonymous pipes."""
import argparse
import base64
import binascii
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
import json
import os
import wave
from pathlib import Path
import sys
import time

HOME = Path(__file__).resolve().parent
sys.path.insert(0, str(HOME))
# Packaged desktop uses a read-only code directory alongside a separate
# installation of audio18, native19, notation20 and their data.
asr_modules = os.environ.pop('MORAI_VOICE3_ASR', '')
if asr_modules and not (HOME/'asr').is_dir():
    sys.path.append(str(Path(asr_modules).resolve(strict=True)))
os.environ.setdefault('OPENBLAS_NUM_THREADS','1')
from model import Decoder
from editor import Editor, needs_editor, protected
from evidence import verify, needs_recheck, model_phrase
from review import token as audio_key, inspect_audio
import hashlib
from dataclasses import replace
from notation import read_terms
from speech import Audio, Turn, MAX_BYTES
import chipnames
import modelcodes
from spelling import Lexicon
from termsearch import TermLookup, eligible, replay_span, prepare_https

VERSION = '3.0'


def options(p):
    mode = p.get('mode','auto')
    if mode not in ('auto','edit','exact'):
        raise ValueError('未知整理模式')
    brand = p.get('brand',True)
    if type(brand) is not bool:
        raise ValueError('词典开关不正确')
    return dict(terms=read_terms(p.get('terms',[])),mode=mode,brand=brand)


def write(data):
    line=json.dumps(data,ensure_ascii=False,allow_nan=False,separators=(',',':'))
    sys.stdout.buffer.write(line.encode('utf8')+b'\n')
    sys.stdout.buffer.flush()


class Voice:
    def __init__(self, root, send=write):
        self.root=Path(root).resolve(strict=True)
        self.send=send
        self.audio=self.llm=self.turn=None
        self.editor=Editor(None)
        self.token=0
        self.seq=0
        self.opts={}
        self.speculator=ThreadPoolExecutor(max_workers=1)
        self.warming=None
        self.output_lock=Lock()
        self.cached=None
        self.active=None
        self.last=None
        self.audit=None
        self.reedit=False
        self.excerpts=False
        self.online=False
        self.partials=[]
        self.lookup=None
        self.trust_store=None
        self.model_reads={}
        self.model_probes=0

    def display(self, text):
        if (not text or self.opts.get('mode')=='exact' or not self.opts.get('brand')
                or protected(text) or any(t in text for t in self.opts['terms'])):
            return text
        return chipnames.render(text,speech=True)

    def emit(self, event, **values):
        if event=='draft':
            # Only the tail of a few distinct hypotheses, never persisted.
            live=values.get('live')
            if self.online and live and (not self.partials or self.partials[-1]!=live[-160:]):
                self.partials.append(live[-160:])
                del self.partials[:-4]
            for key in ('stable','live'):
                if key in values:
                    values[key]=self.display(values[key])
        # The editor can finish loading while a turn is producing partials.
        # Never interleave bytes on stdout or attach readiness to that turn.
        with self.output_lock:
            self.send(dict(id=0 if event in ('loading','ready') else self.token,
                           event=event,**values))

    def start(self, *, text_only=False, no_edit=False, stream_early=False):
        start=time.perf_counter()
        def launch():
            if no_edit:
                return
            decoder=None
            try:
                decoder=Decoder(self.root).start()
                editor=Editor(decoder)
                editor.warm()
                self.editor=editor
                self.llm=decoder
            except Exception:
                if decoder:
                    decoder.close()
                self.llm=None
                self.editor=Editor(None)
        job=self.speculator.submit(launch)
        if not text_only:
            self.audio=Audio(self.root)
            self.emit('loading',asr=self.audio.rec.backend,version=VERSION,
                      streaming=stream_early,labelFinish=stream_early,vad=bool(self.audio.vad),
                      ms=round((time.perf_counter()-start)*1000))

        def ready():
            job.result()
            self.emit('ready',version=VERSION,asr=self.audio.rec.backend if self.audio else '',
                      llm=self.llm is not None,vad=bool(self.audio and self.audio.vad),
                      ms=round((time.perf_counter()-start)*1000))

        if stream_early and not text_only:
            # Join the same single-worker queue *after* launch. The pipe can
            # process audio now, but final editing must await the real outcome.
            self.warming=self.speculator.submit(ready)
        else:
            ready()

    def clear(self):
        if self.cached is not None:
            self.cached[1].cancel()
            self.cached=None
        if self.active is not None and self.active.done():
            self.active=None
        if self.turn is not None:
            self.turn.clear()
        self.turn=None
        self.audit=None
        self.reedit=False
        self.excerpts=False
        self.seq=0
        self.opts={}
        self.online=False
        self.partials.clear()
        self.model_reads.clear()
        self.model_probes=0

    def close(self):
        try:
            self.clear()
            if self.lookup:
                self.lookup.close()
                self.lookup=None
            self.speculator.shutdown(wait=True,cancel_futures=True)
            if self.audio:
                self.audio.close()
        finally:
            if self.llm:
                self.llm.close()

    def speculate(self):
        turn=self.turn
        if (not turn.auto or not turn.vad or not self.llm or self.opts['mode']=='exact'
                or turn.vad.idle<.70 or turn.vad.idle>1.2
                or self.active and not self.active.done()):
            return
        preview='\n'.join(turn.parts+[turn.tail])
        if self.opts['mode']=='auto' and not needs_editor(preview):
            return
        if len(preview)>750 or protected(preview) or needs_recheck(preview):
            return
        try:
            text=turn.snapshot()
        except (OSError,RuntimeError,ValueError):
            return
        if text and (not self.cached or text!=self.cached[0]):
            self.active=self.speculator.submit(self.editor.write,text,speech=True,**self.opts)
            self.cached=(text,self.active)
            self.active.add_done_callback(self._drop_finished)

    def _drop_finished(self, job):
        if self.active is job:
            self.active=None

    def _terms(self):
        if self.lookup is None:
            self.lookup=TermLookup(self.editor.dictionary() or Lexicon(self.root))
        return self.lookup

    def _relisten(self,source):
        # Two short local re-decodes only for an uncertain technical name.
        # Neither view is ever sent to a provider or saved in the cache.
        if (not self.online or len(self.turn.spans)!=1 or len(self.turn.buf)>7*32000
                or protected(source) or not eligible(source,self.opts['terms'])):
            return ()
        try:
            lookup=self._terms()
            roman=modelcodes.initial_label(source,lookup.lexicon) if not self.opts['terms'] else None
            if roman:
                from codeaudio import initials_views
                from speech import utter
                reads=initials_views(self.turn.buf,len(roman)-3)
                return tuple(utter(self.turn.rec,view) for view in reads)
            family=modelcodes.family_candidate(source,lookup.lexicon)
            if family:
                from codeaudio import label_views
                from speech import utter
                reads=label_views(self.turn.buf,family[1])
                return tuple(utter(self.turn.rec,view) for view in reads)
            item=replay_span(source,lookup.lexicon)
            if not item or lookup.known(item):
                return ()
            from audio18 import views
            from speech import utter
            return tuple(utter(self.turn.rec,view) for i,view in enumerate(views(self.turn.buf)) if i)
        except (OSError,ValueError,RuntimeError,KeyError,TypeError):
            return ()

    def _prepare_model(self):
        """Use a short pause to read a local prefix, never to send a query.

        At most one decode per packet and two per turn. An ASR preview is
        only a hint about where to cut. The final transcript must pass all
        checks again and request the exact same PCM before we reuse a read.
        """
        turn=self.turn
        if (not self.online or self.model_probes>=2 or not turn.vad
                or turn.parts or not turn.tail or len(turn.buf)>7*32000
                or turn.vad.frames<8 or not .096<=turn.vad.idle<=.60
                or len(self.opts['terms'])>78 or (self.warming and not self.warming.done())):
            return
        if (abs(time.perf_counter()-turn.started-len(turn.buf)/32000)>.25
                or protected(turn.tail) or not eligible(turn.tail,self.opts['terms'])):
            return
        # The explicit digit check begins with a complete waveform.
        # A growing preview could never reuse that read after release.
        if '数字' in turn.tail:
            return
        item=modelcodes.suspect(turn.tail,self.opts['terms'])
        labels=() if item or self.opts['terms'] else modelcodes.repairable(turn.tail)
        if len(labels)!=1 and (not item or not item.original.isalpha() or item.proposed[-1].isdigit()):
            return
        from speech import utter
        previous=self.model_probes
        def read(pcm):
            key=hashlib.sha256(pcm).digest()
            if key not in self.model_reads:
                if self.model_probes>previous:
                    return ''
                self.model_probes+=1
                self.model_reads[key]=utter(turn.rec,pcm)
            return self.model_reads[key]
        try:
            if labels:
                modelcodes.repair_labels(labels,turn.buf,read)
            else:
                modelcodes.acoustic(item,turn.tail,turn.buf,read)
            if self.model_probes==previous:
                # The vowel check already decided, or there is no reliable
                # cut. Don't run it on every silent packet. The final pass
                # always measures the completed audio again.
                self.model_probes=2
        except (OSError,ValueError,RuntimeError,TypeError):
            self.model_reads.clear()
            self.model_probes=2

    def _model_span(self,source):
        # Don't upload on partial recognition. Select at most one finished
        # short segment and only when the entire turn is eligible.
        if (not self.online or len(self.opts['terms'])>78 or protected(source)
                or not eligible(source,self.opts['terms'])):
            return None
        item=modelcodes.suspect(source,self.opts['terms'])
        if not item or self.turn.parts!=source.split('\n') or len(self.turn.spans)!=len(self.turn.parts):
            return None
        index=source.count('\n',0,item.start)
        lo,hi=self.turn.spans[index]
        if not 0<=lo<hi<=len(self.turn.buf) or hi-lo>7*32000:
            return None
        local=replace(item,start=item.start-source.rfind('\n',0,item.start)-1)
        return item,local,self.turn.parts[index],lo,hi

    def _finish(self, source, audio, before, original=None, acoustic="", unsure=False, heard=(),
                model_span=None, labels=(), **meta):
        draft=source if original is None else original
        asr_ms=round((time.perf_counter()-before)*1000)
        self.emit('writing',draft=self.display(draft) if audio and not unsure else draft,asrMs=asr_ms)
        opts=self.opts
        waiting=self.warming is not None and opts['mode']!='exact'
        # A short, complete product label follows the deterministic path in
        # Editor.write. Never release a provisional draft or an unchecked
        # spelling. All ordinary prose, revisions and audits still wait.
        early=(waiting and not self.warming.done() and audio and opts['brand']
               and not unsure and not acoustic and self.audit is None and not self.cached
               and 0<meta.get('audioMs',0)<=7000 and not protected(source)
               and modelcodes.label(source))
        if waiting and not early:
            self.warming.result()
        # No lookup on provisional audio, typed text, audit, or conflicting
        # acoustic evidence. Check both ASR passes before deriving a query.
        if (audio and self.online and not unsure and len(opts['terms'])<=78
                and all(not protected(s) and eligible(s,opts['terms']) for s in (draft,source))):
            try:
                if labels and source==draft and not opts['terms'] and not self.audit:
                    from speech import utter
                    def read_label(pcm):
                        # Bound the total, including all repeated labels.
                        if meta.get('termReplays',0)>=4:
                            return ''
                        meta['termReplays']=meta.get('termReplays',0)+1
                        if self.model_reads:
                            key=hashlib.sha256(pcm).digest()
                            if key in self.model_reads:
                                meta['termPrefetched']=meta.get('termPrefetched',0)+1
                                return self.model_reads[key]
                        return utter(self.turn.rec,pcm)
                    repair=modelcodes.repair_labels(labels,self.turn.buf,read_label)
                    fixed,anchors,stats=source,(),dict(searched=0,cached=0)
                    if repair:
                        accepted=not repair.query
                        if repair.query:
                            result,stats=self._terms().resolve_model(
                                repair.query,repair.item,lambda:1,warming=self.warming if early else None)
                            accepted=result!=repair.query
                        if accepted:
                            fixed,anchors=repair.text,(repair.code,)
                elif model_span and source==draft:
                    item,local,segment,lo,hi=model_span
                    audio_slice=self.turn.buf[lo:hi]
                    support=modelcodes.screen(local,segment,audio_slice)
                    def replay():
                        from speech import utter
                        def decode(pcm):
                            meta['termReplays']=meta.get('termReplays',0)+1
                            if self.model_reads:
                                key=hashlib.sha256(pcm).digest()
                                if key in self.model_reads:
                                    meta['termPrefetched']=meta.get('termPrefetched',0)+1
                                    return self.model_reads[key]
                            return utter(self.turn.rec,pcm)
                        return modelcodes.acoustic(local,segment,audio_slice,decode,screened=support)
                    if support < 0:
                        fixed,stats=source,dict(searched=0,cached=0)
                    else:
                        fixed,stats=self._terms().resolve_model(
                            source,item,replay,opts['terms'],warming=self.warming if early else None)
                    anchor=item.proposed if fixed!=source else item.raw
                    if (fixed==source and modelcodes.SHAPE.fullmatch(item.original)
                            and item.original in modelcodes.render(source)):
                        # Preserve the disputed letter. Independently heard
                        # digits in the rest of the code can still be formatted.
                        anchor=item.original
                    anchors=(anchor,)
                else:
                    lookup=self._terms()
                    family=modelcodes.family_candidate(source,lookup.lexicon) if heard else None
                    roman=(modelcodes.initial_label(source,lookup.lexicon) if heard and
                           source==draft and not opts['terms'] and not self.audit else None)
                    if roman:
                        # initials_views already checked the current vowel.
                        # Nothing can leave the machine until both whole
                        # labels match. Only the canonical public pair is
                        # eligible, never the unrecognized Latin input.
                        fixed,anchors,stats=source,(),dict(searched=0,cached=0)
                        item=modelcodes.heard_label(
                            roman,heard,spelled=bool(modelcodes.LOWER_LABEL.fullmatch(source)))
                        if item:
                            resolved,stats=lookup.resolve_model(
                                roman,item,lambda:1,warming=self.warming if early else None)
                            if resolved!=roman:
                                fixed=resolved+('。' if source.endswith(('.', '。')) else '')
                                anchors=(item.proposed,)
                    elif family:
                        # Local-only. Never submit the unfamiliar name or the
                        # complete label to the search provider.
                        fixed=modelcodes.confirm_family(source,family,heard)
                        anchors=()
                        stats=dict(searched=0,cached=0)
                    else:
                        fixed,anchors,stats=lookup.resolve(source,opts['terms'],self.partials,heard)
                if heard:
                    meta['termReplays']=len(heard)
                if stats['searched'] or stats['cached']:
                    meta['termCheck']=stats
                if anchors:
                    opts=dict(opts,terms=tuple(dict.fromkeys(opts['terms']+anchors)))
                source=fixed
            except (OSError,ValueError,RuntimeError,KeyError,TypeError):
                # Local dictation must work with a missing reading index or
                # failed search adapter. No transcript or query in diagnostics.
                pass
        if (model_span or labels) and self.turn:
            self.turn.clear()
        direct=None
        if early:
            # Repeat the label check *after* the normal term and fidelity
            # checks. A temporary editor cannot observe a partially loaded
            # decoder. Its result is usable only for a completed label.
            if not protected(source) and modelcodes.label(source):
                checked=Editor(None).write(source,speech=True,**opts)
                if checked['mode']=='direct' and modelcodes.label(checked['text']):
                    direct=checked
            if direct is None:
                self.warming.result()
        if direct is not None:
            result=direct
            meta.update(labelComplete=True)
        elif unsure:
            result=dict(text=draft,editMs=0,mode='review',model={},reason=acoustic+'，保留初稿')
        elif audio and self.cached and self.cached[0]==source and opts is self.opts:
            result=dict(self.cached[1].result())
            meta.update(prefetched=True,computeMs=result['editMs'])
            result['editMs']=max(0,round((time.perf_counter()-before)*1000)-asr_ms)
        else:
            result=self.editor.write(source,speech=audio,**opts)
        if acoustic:
            meta.update(acoustic=acoustic)
        self.emit('done',draft=draft,asrMs=asr_ms,
                  totalMs=round((time.perf_counter()-before)*1000),**result,**meta)

    def handle(self, obj):
        if not isinstance(obj,dict) or type(obj.get('id')) is not int or not 0<obj['id']<=2147483647:
            raise ValueError('请求编号错误')
        cmd=obj.get('op')
        if cmd in ('begin','wav','text'):
            if self.turn is not None:
                raise ValueError('请先结束当前录音')
            self.token=obj['id']
            self.opts=options(obj)
            self.online=(cmd in ('begin','wav') and obj.get('onlineTerms') is True
                         and self.opts['mode']!='exact' and self.opts['brand'] and not obj.get('audit'))
            if obj.get('audit') is True:
                self.audit=obj.get('draft')
                self.reedit=obj.get('reedit') is True
                self.excerpts=cmd=='wav' and obj.get('excerpts') is True
                if (cmd=='text' or not self.last or not isinstance(self.audit,str)
                        or hashlib.sha256(self.audit.encode('utf8')).digest()!=self.last[1]):
                    raise ValueError('只能复核本次录音对应的初稿')
            elif cmd!='text':
                self.last=None
            if cmd=='text':
                text=obj.get('text')
                if not isinstance(text,str) or not text.strip() or len(text)>20000:
                    raise ValueError('请提供 1 至 20000 字的有效初稿')
                self._finish(text,False,time.perf_counter())
                self.clear()
                return
            if not self.audio:
                raise ValueError('当前会话只支持文字')
            if self.online and self.trust_store is None:
                self.trust_store=self.speculator.submit(prepare_https)
            auto=obj.get('auto',True)
            if type(auto) is not bool:
                raise ValueError('请检查自动停录设置')
            silence=obj.get('silenceMs',2300)
            if type(silence) is not int or silence not in (1200,2300,3500):
                raise ValueError('停顿时间设置无效')
            self.turn=Turn(self.audio,self.emit,auto,silence)
            if cmd=='begin':
                self.emit('begun')
                return
            path=obj.get('path')
            if (not isinstance(path,str) or len(path)>2000 or not Path(path).is_absolute()
                    or path.startswith(('//','\\\\')) or not path.lower().endswith('.wav')):
                raise ValueError('请选择本机 WAV 文件')
            self.complete(Path(path))
            return
        if not self.turn or obj['id']!=self.token:
            raise ValueError('录音编号不匹配')
        if cmd=='abort':
            self.clear()
            self.emit('aborted')
            return
        seq=obj.get('seq')
        if type(seq) is not int or seq!=self.seq:
            raise ValueError('采集块顺序不完整，已停止本次整理')
        if cmd=='pcm':
            data=obj.get('data')
            if not isinstance(data,str) or not 0<len(data)<=90000:
                raise ValueError('采集块大小不正确')
            raw=base64.b64decode(data,validate=True)
            if len(raw)>64000:
                raise ValueError('每次最多接收两秒单声道音频')
            self.turn.push(raw,preview=self.audit is None)
            if self.audit is None:
                self._prepare_model()
                self.speculate()
            self.seq+=1
        elif cmd=='finish':
            if obj.get('bytes')!=len(self.turn.buf):
                raise ValueError('音频长度不一致，请重试')
            self.complete()
        else:
            raise ValueError('未知操作')

    def complete(self, path=None):
        before=time.perf_counter()
        try:
            if self.audit is not None:
                if path is not None:
                    from speech import read_pcm
                    self.turn.buf.extend(read_pcm(path))
                if audio_key(self.turn.buf)!=self.last[0]:
                    raise ValueError('录音内容已变化，请重新导入')
                if not self.reedit:
                    items=inspect_audio(self.audio.rec,self.turn.buf,self.audit,self.last[2],self.emit)
                    if self.excerpts:
                        # One bounded pipe message per different audio span.
                        # Playback uses the exact stream checked above. Never
                        # accept arbitrary offsets or export to a temporary file.
                        spans=sorted({(it['lo'],it['hi']) for it in items})
                        for lo,hi in spans:
                            if not 0<=lo<hi<=len(self.turn.buf)//32 or hi-lo>19000:
                                raise ValueError('复听片段的范围无效')
                            pcm=self.turn.buf[32*lo:32*hi]
                            self.emit('excerpt',lo=lo,hi=hi,pcm=base64.b64encode(pcm).decode('ascii'))
                    self.emit('reviewed',items=items,ms=round((time.perf_counter()-before)*1000))
                    return
                # Reuse exactly the first ASR pass. Re-run the original audio
                # checks with the user's current terms and formatting options.
                source=self.audit
                self.turn.parts=source.split('\n')
                self.turn.spans=list(self.last[2])
                self.turn.splits=[[lo//32,hi//32] for lo,hi in self.turn.spans]
            else:
                source=self.turn.finish(path)
                self.last=(audio_key(self.turn.buf),hashlib.sha256(source.encode('utf8')).digest(),
                           tuple(self.turn.spans))
            meta=dict(audioMs=len(self.turn.buf)//32,parts=self.turn.splits,
                      previews=self.turn.preview_calls)
            original=source
            checkable=not protected(source)
            if not checkable and self.opts['brand']:
                clean_name=model_phrase(source)
                checkable=bool(clean_name and not protected(clean_name))
            if self.opts['mode']!='exact' and checkable and needs_recheck(source):
                source,note,unsure=verify(self.turn,source,self.opts['terms'],self.opts['brand'])
                meta.update(acoustic=note,unsure=unsure)
            unchanged=source==original and not meta.get('unsure') and not self.audit
            labels=()
            if (unchanged and self.online and not self.opts['terms'] and not protected(source)
                    and eligible(source,()) and len(self.turn.buf)<=16*32000):
                labels=modelcodes.repairable(source)
            item=self._model_span(source) if unchanged and not labels else None
            heard=self._relisten(source) if unchanged and not (item or labels) else ()
            if not (item or labels):
                self.turn.clear()
            self._finish(source,True,before,original=original,heard=heard,model_span=item,labels=labels,**meta)
        finally:
            self.clear()

    def serve(self):
        while True:
            line=sys.stdin.buffer.readline(262145)
            if not line:
                return
            if len(line)>262144 or not line.endswith(b'\n'):
                self.emit('error',message='请求过长，工作进程将重新加载')
                return
            try:
                msg=json.loads(line)
                if msg=={'op':'quit'}:
                    return
                self.handle(msg)
                del msg
            except (ValueError,TypeError,OSError,RuntimeError,IndexError,KeyError,binascii.Error,wave.Error,EOFError) as e:
                self.clear()
                detail=str(e)
                message=detail if isinstance(e,ValueError) and detail[:1] and '\u4e00'<=detail[0]<='\u9fff' else (
                    '请检查本地音频、采集顺序和显卡。支持 0.3 至 300 秒、单声道或双声道的 WAV。')
                self.emit('error',message=message)


def main():
    ap=argparse.ArgumentParser(description='MORAI Voice 3.0 · 本地语音成稿')
    ap.add_argument('--root',type=Path,default=HOME.parent)
    group=ap.add_mutually_exclusive_group(required=True)
    group.add_argument('--worker',action='store_true')
    group.add_argument('--wav',type=Path)
    group.add_argument('--text',action='store_true',help='从标准输入读取 UTF-8 文本')
    ap.add_argument('--mode',choices=['auto','edit','exact'],default='auto')
    ap.add_argument('--terms',default='')
    ap.add_argument('--json',action='store_true')
    ap.add_argument('--no-brand',action='store_true')
    args=ap.parse_args()
    def output(item):
        if args.worker:
            write(item)
        elif item['event']=='done' and not args.json and item.get('reason'):
            print(item['reason'],file=sys.stderr)
            sys.stdout.buffer.write(item['text'].encode('utf8')+b'\n')
        elif item['event']=='done':
            if args.json:
                write(item)
            else:
                sys.stdout.buffer.write(item['text'].encode('utf8')+b'\n')
    v=Voice(args.root,output)
    try:
        v.start(text_only=args.text,no_edit=args.mode=='exact',stream_early=args.worker)
        if args.worker:
            v.serve()
        else:
            cmd=dict(id=1,mode=args.mode,terms=args.terms,brand=not args.no_brand)
            if args.text:
                cmd.update(op='text',text=sys.stdin.buffer.read(100000).decode('utf-8-sig').strip())
            else:
                cmd.update(op='wav',path=str(args.wav.absolute()))
            v.handle(cmd)
    except (BrokenPipeError,KeyboardInterrupt):
        return 1
    except Exception:
        if args.worker:
            v.emit('fatal',message='加载失败，请核查本机模型目录、运行库与显存')
        else:
            print('无法处理输入，请检查模型路径、输入格式及显存。',file=sys.stderr)
        return 2
    finally:
        v.close()
    return 0


if __name__=='__main__':
    raise SystemExit(main())
