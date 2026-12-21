"""Read-only Windows previews. This module is included in local.py at build time."""
from contextlib import contextmanager
from concurrent.futures import ThreadPoolExecutor


class FirstDraft:
    """Forward only the first decode of each exact, unmodified segment."""
    def __init__(self, emit):
        self.emit = emit
        self.index = 0

    def __call__(self, i, n):
        self.index = i
        self.emit(dict(progress=i, count=n))

    def show(self, i, n, text):
        if text and len(text) <= 1536 and not any(ord(c) < 32 and c not in '\r\n\t' for c in text):
            self.emit(dict(progress=i, count=n, interim=text))


@contextmanager
def early_read(rec, pcm, progress, *, ahead=False):
    """Scope a tap to one request in the sequential, single-owner local worker.

    The editor deliberately overlaps the first decode with feature extraction
    from the same samples. The callback can therefore run on a helper thread.
    The pipeline joins it before requesting the next section or returning.
    Do not interfere with native retries, constrained decoding, or rereads.
    """
    if not isinstance(progress, FirstDraft):
        yield
        return
    import audio19
    sections = list(audio19.ranges(pcm))
    native = rec.transcribe
    if 'transcribe' in vars(rec):
        yield
        return

    last = 0
    pending = None
    executor = (ThreadPoolExecutor(1, thread_name_prefix='asr-next')
                if ahead and len(sections) > 1 else None)

    def with_preview(raw):
        nonlocal last, pending
        i = progress.index
        if i <= last or i > len(sections):
            return native(raw)
        a, b = sections[i - 1]
        if raw != pcm[a:b]:
            return native(raw)
        last = i
        if pending is not None and i == pending[0]:
            # The token also binds to this immutable slice. Re-raise native
            # errors normally. Never return a text from the wrong segment.
            result = pending[1].result()
            pending = None
        else:
            result = native(raw)
        progress.show(i, len(sections), result[0])
        if executor and i < len(sections):
            a, b = sections[i]
            clip = pcm[a:b]
            if audio19.activity(clip) >= 8:
                pending = i + 1, executor.submit(native, clip)
        return result

    rec.transcribe = with_preview
    try:
        yield
    finally:
        try:
            if executor:
                executor.shutdown(wait=True, cancel_futures=True)
        finally:
            del rec.transcribe
            pending = None
            progress.index = 0

