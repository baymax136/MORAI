"""Keep the native error status across the isolated ASR boundary.

Only a decoder length limit (18) or repetition guard (19) has a usable partial.
An interrupted draft never enters the editing pipeline as a complete utterance.
"""
from pathlib import Path
import json,os,sys,subprocess,threading
import numpy as np

HERE=Path(__file__).resolve().parent
if __name__=='__main__':
    home=HERE if (HERE/'audio18.py').is_file() else HERE.parent/'v18'
    sys.path.insert(0,str(home))
from audio18 import _Native,Recognizer as Previous,signature,checked,views,MAX_PCM


class Native(_Native):
    def check(self,code):
        if code in (18,19) and getattr(self,'decoding',False):
            self.interrupted=code
        else:
            super().check(code)

    def observe(self,pcm):
        self.interrupted=0
        self.decoding=True
        try:
            text=self.decode(pcm)
            return text,self.interrupted
        finally:
            self.decoding=False


def serve(binpath,models):
    def reply(**data):
        sys.stdout.buffer.write((json.dumps(data)+'\n').encode('ascii'))
        sys.stdout.buffer.flush()
    with Native(binpath,models) as native:
        reply(backend=native.backend)
        while True:
            head=sys.stdin.buffer.read(4)
            if not head:
                return
            size=int.from_bytes(head,'little')
            if len(head)!=4 or size%2 or not 7680<=size<=MAX_PCM:
                raise ValueError('Invalid request')
            raw=sys.stdin.buffer.read(size)
            if len(raw)!=size:
                raise ValueError('Incomplete request')
            text,status=native.observe(raw)
            reply(id=signature(raw),text=text,status=status)
            del raw,text


def retry(observe,raw,first=None,level=0):
    """Prefer complete decodes. Never append a retry to a partial prefix."""
    raw=checked(raw)
    initial,status=observe(raw) if first is None else first
    if not status:
        return initial,dict(status=0,attempts=1)
    if status not in (18,19):
        raise RuntimeError('Unexpected ASR failure')
    n=1
    for view in list(views(raw))[1:]:
        y,code=observe(view)
        n+=1
        if code not in (0,18,19):
            raise RuntimeError('Unexpected ASR retry failure')
        if not code and y.strip():
            return y,dict(status=status,attempts=n,redecoded=1)
    if level>=2 or len(raw)<32000:
        raise RuntimeError('识别提前停止，多次重听仍不完整。请检查原录音。')
    wave=np.frombuffer(raw,'<i2')
    at=np.arange(int(.32*len(wave)),int(.68*len(wave)),160)
    energy=wave[(at[:,None]+np.arange(-160,160)[None,:])].astype(np.float32).std(axis=1)
    cut=int(at[np.argmin((energy+8.)*(1.+np.abs(at/len(wave)-.5)))])*2
    parts=[]
    for half in (raw[:cut],raw[cut:]):
        part,info=retry(observe,half,level=level+1)
        if not part:
            raise RuntimeError('分段重听未能取得完整结果')
        parts.append(part)
        n+=info['attempts']
    return ''.join(parts),dict(status=status,attempts=n,resegmented=1)


class Recognizer(Previous):
    def __init__(self,binpath,sayit):
        self.lock=threading.RLock()
        home=Path(binpath).resolve(strict=True)
        self.models=Path(sayit).resolve(strict=True)
        self.child=subprocess.Popen(
            [sys.executable,'-I','-B','-u',str(Path(__file__).resolve()),'--asr',str(home),str(self.models)],
            cwd=home/'target/release',stdin=subprocess.PIPE,stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        try:
            self.backend=self._call()['backend']
        except BaseException:
            self.close()
            raise

    def observe(self,pcm):
        raw=checked(pcm)
        with self.lock:
            msg=self._call(raw)
        if (msg.get('id')!=signature(raw) or type(msg.get('text'))!=str or
                type(msg.get('status'))!=int or msg['status'] not in (0,18,19)):
            raise RuntimeError('Invalid ASR response')
        return msg['text'],msg['status']

    def transcribe(self,pcm):
        return retry(self.observe,pcm)

    def decode(self,pcm):
        return self.transcribe(pcm)[0]


if __name__=='__main__' and sys.argv[1:2]==['--asr']:
    serve(*sys.argv[2:])
