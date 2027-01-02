"""Pipeline the local worker with request-local analysis of the same bytes.

Only the isolated native recognizer performs IO on the helper thread.
The editor, including all CUDA state, stays on the calling thread. The
join precedes any decision. No partial drafts are displayed or cached.
"""
from concurrent.futures import ThreadPoolExecutor
import os
from audio18 import activity,review
import once19


def use(editor,raw,rec,context):
    from language19 import Recognizer
    from polish19 import Editor
    return (type(rec)is Recognizer and type(editor)is Editor and type(raw)is bytes
            and isinstance(context,str) and editor._listener is not None
            and editor._listener.models==rec.models and 'Vulkan' in rec.backend
            and editor.semantic.provider.device=='cuda'
            and os.environ.get('MORAI_POLISH_OVERLAP')!='0' and activity(raw)>=10)


def likely(track,raw,text,full):
    import agreement19,attribution19,alerts19,listen19
    if not track.events:return False
    return bool(full or agreement19.confused(track,text)
                or alerts19.trigger(track,text,len(raw)//32)
                or attribution19.leading(track,text)
                or attribution19.locations(track,text,raw,False)
                or any(z.width-z.right+z.left>=2 for z in listen19.candidates(track,text)))


@once19.scoped
def prepare(editor,text,raw,rec,*,context,full,valid):
    with ThreadPoolExecutor(1,thread_name_prefix='morai-asr') as pool:
        call=pool.submit(rec.transcribe,raw)
        track=editor.acoustic(rec.models,raw)
        x,meta=call.result()
        tape=once19.frame(raw)
        def listener(clip):
            if type(clip)is bytes and clip==raw:
                if tape is not None:
                    once19.remember(tape[0],raw,tape[1])
                return track
            return editor.acoustic(rec.models,clip)
        options=dict(listener=listener)
        if x and valid(x) and likely(track,raw,x,full):
            check=pool.submit(review,rec,raw,initial=x)
            options['draft']=editor.analyze(x,context=context,terms=())
            options['packet']=check.result()
        return x,meta,options
