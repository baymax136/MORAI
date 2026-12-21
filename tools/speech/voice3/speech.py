"""Local 16 kHz capture. Incremental previews never become final source by concatenation."""
import hashlib
from concurrent.futures import ThreadPoolExecutor
import sys
from pathlib import Path
import time
import numpy as np

HERE = Path(__file__).resolve().parent
AUDIO = HERE / 'asr'
if not AUDIO.is_dir():
    AUDIO = HERE.parent / 'polish' / 'v18'
    sys.path.insert(0, str(HERE.parent / 'polish' / 'v19'))
sys.path.insert(0, str(AUDIO))
from audio18 import activity, ranges, read_pcm
from native19 import Recognizer

BPS = 32000
MAX_BYTES = 300 * BPS
VAD_HASH = '9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'


class VoiceDetector:
    """Silero on CPU. It controls when to ask for a preview/stop, never trims audio."""
    def __init__(self, root):
        weights = root / 'sayit/silero_vad.onnx'
        data = weights.read_bytes()
        if hashlib.sha256(data).hexdigest() != VAD_HASH:
            raise ValueError('端点模型校验失败')
        sys.path.insert(0, str(root / 'morai-polish/runtime'))
        import onnxruntime as ort
        config = ort.SessionOptions()
        config.intra_op_num_threads = 1
        config.inter_op_num_threads = 1
        config.log_severity_level = 3
        self.model = ort.InferenceSession(data, config, providers=['CPUExecutionProvider'])
        self.reset()

    def reset(self):
        self.h = np.zeros((2, 1, 64), np.float32)
        self.c = self.h.copy()
        self.cursor = self.last = self.frames = 0

    def feed(self, pcm):
        while self.cursor + 1024 <= len(pcm):
            x = np.frombuffer(pcm, dtype='<i2', count=512, offset=self.cursor)
            signal = x.reshape(1, -1).astype(np.float32) / 32768.
            del x
            p, self.h, self.c = self.model.run(None, {'x': signal, 'h': self.h, 'c': self.c})
            self.cursor += 1024
            if float(p[0, 0]) >= .38:
                self.last = self.cursor
                self.frames += 1

    @property
    def idle(self):
        return (self.cursor-self.last)/BPS if self.frames >= 4 else 0


class Audio:
    def __init__(self, root):
        # The GPU recognizer verifies its weights in a separate process.
        # Overlap CPU endpoint initialization without skipping either check.
        with ThreadPoolExecutor(max_workers=1) as pool:
            vad = pool.submit(VoiceDetector, root)
            self.rec = Recognizer(root / 'sayit/runtime-2.2.1', root / 'sayit')
            try:
                self.vad = vad.result()
            except (ImportError, OSError, ValueError, RuntimeError):
                # Manual stop still works if endpoint detection is unavailable.
                self.vad = None
            except BaseException:
                self.rec.close()
                raise

    def close(self):
        self.rec.close()


def utter(rec, pcm):
    if len(pcm) < 7680 or activity(pcm) < 4:
        return ''
    return rec.transcribe(pcm)[0].strip()


class Turn:
    """Only the audio cursor is authoritative. Speculative suffixes are replaceable.

    The offline and live paths share exactly the same boundary function. Beyond
    19 s, the lowest-energy boundary in [10,17] s cannot change with more input.
    No partial chunk, pause, or time threshold discards a frame.
    """
    def __init__(self, audio, emit, auto=True, silence_ms=2300):
        self.rec = audio.rec
        self.vad = audio.vad
        if self.vad:
            self.vad.reset()
        self.emit = emit
        self.auto = auto
        self.silence = silence_ms/1000
        self.buf = bytearray()
        self.offset = 0
        self.parts = []
        self.spans = []
        self.splits = []
        self.last_preview = 0
        self.last_voice = 0
        self.tail = ''
        self.endpoint_sent = False
        self.last_snapshot = -1
        self.preview_calls = 0
        self.started = time.perf_counter()

    def _commit(self, hi):
        lo = self.offset
        if self.last_preview == hi and self.tail:
            text = self.tail
        else:
            text = utter(self.rec, self.buf[lo:hi])
        self.splits.append([lo//32, hi//32])
        self.offset = hi
        self.tail = ''
        if text:
            self.parts.append(text)
            self.spans.append((lo,hi))

    def _emit(self, live):
        self.emit('draft', stable='\n'.join(self.parts), live=live,
                  audioMs=len(self.buf)//32, sections=len(self.splits))

    def push(self, chunk, *, preview=True):
        if not chunk or len(chunk)%2 or len(self.buf)+len(chunk) > MAX_BYTES:
            raise ValueError('音频长度不合法，单次最长 5 分钟')
        self.buf.extend(chunk)
        n = len(self.buf)
        if self.vad:
            self.vad.feed(self.buf)
        if not preview:
            return
        while n-self.offset > 19*BPS:
            _, end = next(ranges(self.buf[self.offset:self.offset+19*BPS+2]))
            self._commit(self.offset+end)
            self._emit('')
        if self.vad and self.vad.frames >= 4:
            voice = self.vad.last
            # The UI ignores stale endpoints if capture is far ahead. Retry
            # once caught up, without trimming any audio in the worker.
            if (self.auto and self.vad.idle >= self.silence and
                    (not self.endpoint_sent or n-self.endpoint_sent >= 1.5*BPS)):
                self.emit('endpoint', audioMs=n//32)
                self.endpoint_sent = n
            if self.vad.idle < 1.0:
                self.endpoint_sent = False
            if voice <= self.last_voice and self.tail:
                return
        elif self.vad and n < BPS:
            return
        lag = n - max(self.last_preview, self.offset)
        if lag < (.64 if n-self.offset <= 9*BPS else .84)*BPS:
            return
        self.preview_calls += 1
        text = utter(self.rec, self.buf[self.offset:])
        self.last_preview = n
        self.last_voice = self.vad.last if self.vad else 0
        self.tail = text
        if text:
            self._emit(text)

    def snapshot(self):
        """A possible end of turn, used solely to overlap inference with silence.

        The actual final pass still reads all PCM. A different last word, a
        punctuation change, or any later correction invalidates this work.
        """
        if (not self.auto or self.vad is None or self.vad.idle<.70
                or self.last_snapshot==self.vad.last or self.vad.frames<8):
            return None
        self.last_snapshot=self.vad.last
        if len(self.buf)-self.offset<7680:
            return None
        text=utter(self.rec,self.buf[self.offset:])
        if not text:
            return None
        if text!=self.tail:
            self._emit(text)
        self.tail=text
        self.last_preview=len(self.buf)
        self.last_voice=self.vad.last
        return '\n'.join(self.parts+[text])

    def finish(self, file=None):
        if file is not None:
            if self.buf:
                raise ValueError('已有录音')
            self.buf.extend(read_pcm(file))
        if len(self.buf) < .30*BPS:
            raise ValueError('请至少录制 0.3 秒')
        start = self.offset
        for _, end in ranges(self.buf[start:]):
            self._commit(start+end)
            self._emit('')
        draft = '\n'.join(self.parts)
        if not draft:
            raise ValueError('没有识别到有效语音，请检查麦克风或再说一遍')
        return draft

    def clear(self):
        self.buf[:] = b'\x00'*len(self.buf)
        self.buf.clear()
        self.parts.clear()
        self.spans.clear()
        self.tail = ''
        if self.vad:
            self.vad.reset()
