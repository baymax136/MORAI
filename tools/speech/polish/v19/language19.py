"""Optional same-model constrained decodes. Only fixed language hints, never a draft."""
import ctypes as ct
import json,subprocess,sys,threading
import numpy as np
from pathlib import Path
HERE=Path(__file__).resolve().parent
if __name__=='__main__':
    sys.path[:0]=[str(HERE),str(HERE.parent/'v18')]
from audio18 import verified,LIBRARY,checked,signature,MAX_PCM
from native19 import Native,Recognizer as Standard


class Parameters(ct.Structure):
    _fields_=[
        ('struct_size',ct.c_uint64),
        ('task',ct.c_int),('timestamps',ct.c_int),('pnc',ct.c_int),
        ('itn',ct.c_int),('diarize',ct.c_int),
        ('language',ct.c_char_p),('target_language',ct.c_char_p),
        ('keep_special_tags',ct.c_bool),('family',ct.c_void_p),
        ('spec_k_drafts',ct.c_int32),('vocabulary',ct.c_void_p),('n_vocabulary',ct.c_int32),
        ('prompt',ct.c_char_p),('prefix',ct.c_char_p),
        ('transcript_style',ct.c_int),('draft',ct.c_char_p)]


class Hinted(Native):
    def __init__(self,binpath,models):
        super().__init__(binpath,models)
        dll=verified(Path(binpath),'target/release/transcribe.dll',LIBRARY)
        lib=ct.CDLL(str(dll))
        size=lib.transcribe_abi_struct_size
        size.argtypes=[ct.c_int]
        size.restype=ct.c_size_t
        if size(2)!=ct.sizeof(Parameters):
            raise RuntimeError('Wrong transcribe_run_params size')
        self.init=lib.transcribe_run_params_init
        self.init.restype=None
        self.init.argtypes=[ct.POINTER(Parameters)]

    def constrained(self,pcm,language):
        if language not in ('zh','en'):
            raise ValueError('Unsupported language')
        raw=checked(pcm)
        params=Parameters()
        self.init(ct.byref(params))
        if params.struct_size!=ct.sizeof(Parameters):
            raise RuntimeError('Invalid ASR parameters')
        params.language=language.encode('ascii')
        signal=np.frombuffer(raw,dtype='<i2').astype(np.float32)
        signal/=32768.
        try:
            with self.lock:
                if not self.session:
                    raise RuntimeError('Closed ASR session')
                code=self.run(self.session,signal.ctypes.data,signal.size,ct.byref(params))
                if code in (18,19):
                    return ''
                self.check(code)
                return (self.text(self.session) or b'').decode().strip()
        finally:
            signal.fill(0)


def serve(binpath,sayit):
    def reply(**data):
        sys.stdout.buffer.write((json.dumps(data)+'\n').encode('ascii'))
        sys.stdout.buffer.flush()
    with Hinted(binpath,sayit) as engine:
        reply(backend=engine.backend)
        while True:
            head=sys.stdin.buffer.read(4)
            if not head:
                return
            n=int.from_bytes(head,'little')
            if len(head)!=4 or not 7680<=n<=MAX_PCM+1:
                raise ValueError('Invalid ASR size')
            payload=sys.stdin.buffer.read(n)
            if len(payload)!=n:
                raise ValueError('Incomplete local ASR request')
            # PCM16 has an even number of bytes. Only an optional fixed code is permitted.
            zh=bool(n%2)
            if zh:
                if payload[-1:]!=b'\x01':
                    raise ValueError('Invalid language flag')
                raw=payload[:-1]
                value,status=engine.constrained(raw,'zh'),0
            else:
                raw=payload
                value,status=engine.observe(raw)
            reply(id=signature(raw),text=value,status=status,zh=zh)
            del raw,payload,value


class Recognizer(Standard):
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

    def mandarin(self,pcm):
        raw=checked(pcm)
        with self.lock:
            resp=self._call(raw+b'\x01')
        if (resp.get('id')!=signature(raw) or resp.get('zh') is not True or
                type(resp.get('text'))!=str or resp.get('status')!=0):
            raise RuntimeError('Unexpected ASR response')
        return resp['text']


if __name__=='__main__' and sys.argv[1:2]==['--asr']:
    serve(*sys.argv[2:])
