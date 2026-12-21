"""Overlap independent work on a warm, single-owner desktop session.

The transcript editor stays on the caller. Read-only lookups running on
the helper never decode speech or alter a decision. Their results can be
used once, in this scope, by the same listener and on the very same input.
"""
from contextvars import ContextVar
from functools import wraps
import os
import threading

_RUNNING=ContextVar('overlap_current_clip',default=None)


class Context:
    def __init__(self,editor,pcm,rec):
        self.editor=editor
        self.owner=threading.get_ident()
        self.pcm=pcm
        self.rec=rec
        self.timing=None
        self.phases=None


def scoped(call):
    @wraps(call)
    def invoke(editor,pcm,recognizer,**options):
        ctx=Context(editor,pcm,recognizer) if type(pcm)is bytes else None
        token=_RUNNING.set(ctx)
        try:
            return call(editor,pcm,recognizer,**options)
        finally:
            if ctx:
                ctx.__dict__.clear()
            _RUNNING.reset(token)
    return invoke


def current():
    ctx=_RUNNING.get()
    if ctx and ctx.owner==threading.get_ident():
        return ctx


def active():
    return os.environ.get('MORAI_POLISH_SCHEDULE')!='0'


def more(track,text,raw,full):
    """Sufficient triggers already evaluated by _first for a primary draft."""
    if not active():return False
    import edges19,switchback19,seams19
    return bool(switchback19.trigger(track,text) or edges19.find(track,text,raw)
                or seams19.regions(track,text,raw,full))


def prepare(editor,raw,rec,text,track,tape,context,full,need,options):
    stage=current()
    if (not stage or stage.editor is not editor or stage.rec is not rec or stage.pcm is not raw
            or not active() or not tape or context):
        if need:options['draft']=editor.analyze(text,context=context,terms=())
        return
    tap=editor._listener
    if not tap or tap.models!=rec.models:
        if need:options['draft']=editor.analyze(text,context=context,terms=())
        return
    import phase19,alerts19,clockgate19
    side=phase19.eligible(track,text,raw,full) or alerts19.trigger(track,text,len(raw)//32)
    timing=(hasattr(tap,'scorer') and 1100*32<=len(raw)<=21800*32 and clockgate19.safe_text(text)
            and tape[0] is tap.extract and track.simultaneous is not None)
    if not (side or timing):
        if need:options['draft']=editor.analyze(text,context=context,terms=())
        return
    from concurrent.futures import ThreadPoolExecutor
    import torch
    # No concurrent modification of the editor, clock models, or native
    # worker. Only immutable, fully produced encoder frames cross threads.
    def extra():
        phases=None
        clock=None
        with editor._check_lock,torch.inference_mode(),torch.cuda.device(tap.extract.device):
            if tap is not editor._listener:return None,None
            if side:
                clips=list(phase19.audio_views(raw))
                if len(clips)==len(phase19.PHASES):
                    phases=(tap,track,text,clips,tap.batch(clips))
            if timing and hasattr(tap,'scorer'):
                codec=tap.scorer.tokenizer
                ids=codec.encode(text)
                frames=tape[1]
                if (len(ids)<=158 and ''.join(map(codec.piece,ids))==text
                        and 3<=len(frames)<=308 and len(track.logp)==len(frames)):
                    from teacher19 import inspect
                    value=inspect(tap.scorer,[frames],[text])[0]
                    clock=(tap,tap.scorer,frames,text,value)
        return phases,clock
    # The original single-owner path is still the authority on unsupported
    # configurations. Do not speculate on a device under memory pressure.
    if torch.cuda.mem_get_info()[0]<1152*1024**2:
        if need:options['draft']=editor.analyze(text,context=context,terms=())
        return
    with ThreadPoolExecutor(1,thread_name_prefix='morai-scores') as pool:
        ready=pool.submit(extra)
        options['draft']=editor.analyze(text,context=context,terms=())
        try:
            stage.phases,stage.timing=ready.result()
        except (OSError,RuntimeError,MemoryError,ValueError):
            # Fall back to the original synchronous computation. No partial
            # state is returned, and failures in the required operation propagate.
            stage.phases=stage.timing=None


def shifted(editor,models,clips,track,text,raw):
    stage=current()
    if (stage and stage.phases and stage.editor is editor and raw is stage.pcm):
        tap,initial,x,waves,results=stage.phases
        stage.phases=None
        if (tap is editor._listener and models==tap.models and initial is track
                and x==text and waves==clips):
            return results
    return editor.shifted(models,clips)


def observed(tap,frames,text,raw,inspect):
    stage=current()
    if stage and stage.timing and stage.pcm is raw:
        source,model,features,x,result=stage.timing
        stage.timing=None
        if (source is tap and tap.scorer is model and frames is features and text==x):
            return result
    return inspect(tap.scorer,[frames],[text])[0]
