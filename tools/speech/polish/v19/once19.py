"""One immutable encoder result per synchronous audio request.

Only the exact whole recording and the same live encoder can match.
No partial-window matches, mutable buffers, thread sharing or global memo.
Release both the Python and CUDA references even on a rejected request.
"""
from contextvars import ContextVar
from functools import wraps
from threading import get_ident


_REQUEST=ContextVar('morai_audio_frame',default=None)


def scoped(func):
    @wraps(func)
    def wrapped(editor,text,raw,recognizer,**kwargs):
        if type(raw) is not bytes:
            return func(editor,text,raw,recognizer,**kwargs)
        state=[get_ident(),raw]
        mark=_REQUEST.set(state)
        try:
            return func(editor,text,raw,recognizer,**kwargs)
        finally:
            state.clear()
            _REQUEST.reset(mark)
    return wrapped


def remember(tower,pcm,frames):
    state=_REQUEST.get()
    if (state and len(state)==2 and state[0]==get_ident() and type(pcm)is bytes
            and pcm==state[1] and frames is not None):
        state.extend((tower,frames))


def read(tower,pcm):
    state=_REQUEST.get()
    if (state and len(state)==4 and state[0]==get_ident() and type(pcm)is bytes
            and pcm==state[1] and tower is state[2]):
        return state[3]
    return tower(pcm)


def frame(pcm):
    """Hand off only the exact request to the synchronous listener."""
    state=_REQUEST.get()
    if (state and len(state)==4 and state[0]==get_ident() and type(pcm)is bytes
            and pcm==state[1]):
        return state[2],state[3]

