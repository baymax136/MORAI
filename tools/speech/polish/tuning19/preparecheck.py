"""Exercise private capture preparation. Uses fixtures only, never a microphone."""
from pathlib import Path
from types import SimpleNamespace as Obj
from unittest.mock import patch
import argparse
import hashlib
import io
import json
import os
import statistics
import subprocess
import sys
import threading
import time
import wave

START=b'{"operation":"prepareSpeech"}\n'


def checks(home):
    sys.path.insert(0,str(home))
    import local
    header=b'{"samples16Bytes":9600}\n'
    samples=(START*9600)[:9600]
    class Pipe:
        n=0
        device='cuda'
        def start(self):pass
        def prepare_speech(self):
            self.n+=1
            if self.n==2:raise ValueError('fail')
        def request(self,obj,progress):
            return dict(ok=obj.get('_localAudio')==samples)

    for preview,packet,expected in (
            (True,2*START+header+samples+b'{}\n',[True,False]),
            (False,START+b'{}\n',[False,False])):
        p=Pipe()
        output=[]
        with patch.object(sys,'stdin',Obj(buffer=io.BytesIO(packet))),patch.object(local,'emit',output.append):
            local.serve(p,preview)
        if preview:
            assert output.pop(0)==dict(ready=True,device='cuda')
        assert p.n==(2 if preview else 0) and [row['ok']for row in output]==expected

    def instance(device='cuda'):
        obj=local.Session.__new__(local.Session)
        obj.args=Obj(preview=True)
        obj._speech_jobs=[]
        obj.editor=Obj(semantic=Obj(provider=Obj(device=device)),_listener=None,_check_lock=threading.Lock())
        obj.recognizer=None
        obj.binpath=obj.sayit=home
        return obj

    free=[8]
    back=Obj(cuda=Obj(mem_get_info=lambda:(free[0]*1024**3,0)))
    calls=[]
    stop=threading.Event()
    def worker(a,b):
        calls.append('child')
        assert stop.wait(4)
        return Obj(close=lambda:calls.append('close'))
    def listener(ed,b):
        calls.append('listener')
        return 17
    audio=Obj(Recognizer=worker,Listener=listener)
    with (patch.dict(sys.modules,{'torch':back,'audio19':audio}),
          patch.dict(os.environ,MORAI_POLISH_PREPARE='1'),
          patch.object(subprocess,'run',return_value=Obj(stdout=b'8192\n')) as telemetry):
        if sys.platform=='win32':
            for line in [b'4800\n',b'11001\n3800\n',b'N/A\n',b'']:
                telemetry.return_value=Obj(stdout=line)
                q=instance()
                q.prepare_speech()
                q.close()
                assert not calls and not q._speech_jobs
            telemetry.side_effect=subprocess.TimeoutExpired('nvidia-smi.exe',.65)
            assert local._free_gpu()==0
            telemetry.side_effect=None
            telemetry.return_value=Obj(stdout=b'11001\n8300\n')
            assert local._free_gpu()==8*1024**3
        for device,mem,env,preview in [('cpu',8,'1',True),('cuda',4,'1',True),
                                       ('cuda',8,'0',True),('cuda',8,'1',False)]:
            q=instance(device)
            q.args.preview=preview
            os.environ['MORAI_POLISH_PREPARE']=env
            free[0]=mem
            q.prepare_speech()
            q.close()
            assert not calls and not q._speech_jobs
        for cancel in (False,True):
            stop.clear()
            x=instance()
            x.prepare_speech()
            x.prepare_speech()
            assert len(x._speech_jobs)==2
            stop.set()
            if not cancel:
                assert x.asr() is x.recognizer is x.asr()
            x.close()
            assert sorted(calls)==['child','close','listener']
            assert x.editor._listener==17 and not any(j.is_alive()for j in x._speech_jobs)
            calls.clear()

        def broken(*args):
            raise RuntimeError('expected')
        x=instance()
        with patch.object(audio,'Recognizer',broken),patch.object(audio,'Listener',broken):
            x.prepare_speech()
            for j in x._speech_jobs:j.join()
        assert x.recognizer is x.editor._listener is None
        assert x.asr() is x.recognizer
        x.close()
        assert calls==['child','close']
    print('Capture preloading, cancellation, resource guards, recovery and framing passed.')


def trial(home,models,pcm,mode):
    t=time.perf_counter
    start=t()
    cmd=[sys.executable,'-B','-X','utf8','-u',str(home/'local.py'),'--preview',
         '--runtime',str(models/'morai-polish/runtime'),'--sayit',str(models/'sayit')]
    child=subprocess.Popen(cmd,stdin=subprocess.PIPE,stdout=subprocess.PIPE,cwd=home,stderr=subprocess.DEVNULL,
                           env=dict(os.environ,MORAI_POLISH_PREPARE='0' if mode=='off' else '1'),
                           creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
    watchdog=threading.Timer(120,child.kill)
    watchdog.start()
    try:
        ready=json.loads(child.stdout.readline())
        assert ready==dict(ready=True,device='cuda')
        opened=t()
        child.stdin.write(START)
        child.stdin.flush()
        if mode=='during':
            # Simulate the actual capture duration with no access to the device.
            time.sleep(len(pcm)/32000)
        packet=json.dumps(dict(samples16Bytes=len(pcm),firstDraft=True)).encode()+b'\n'+pcm
        send=t()
        child.stdin.write(packet)
        child.stdin.flush()
        interim=None
        while True:
            m=json.loads(child.stdout.readline())
            at=t()
            assert not m.get('error')
            if not m.get('progress'):break
            if m.get('interim') and interim is None:interim=at
        assert interim and 'Vulkan' in m['asrBackend'] and m['draft'] and not m['fallback']
        child.stdin.close()
        assert child.wait(timeout=15)==0
        result={k:m[k]for k in ['draft','text','markers','times','mode','manual','review','accepted','recovered']}
        return dict(mode=mode,openMs=round(1000*(opened-start)),overlapMs=round(1000*(send-opened)),
                    draftMs=round(1000*(interim-send)),doneMs=round(1000*(at-send)),
                    check=hashlib.sha256(json.dumps(result,sort_keys=True).encode()).hexdigest())
    finally:
        watchdog.cancel()
        if child.poll() is None:
            child.kill()
            child.wait()
        child.stdout.close()
        child.stdin.close()


def run(args):
    checks(args.home)
    if not args.cold:return
    with wave.open(str(args.wav),'rb')as f:
        assert (f.getsampwidth(),f.getframerate(),f.getnchannels())==(2,16000,1)
        pcm=f.readframes(f.getnframes())
    modes=['off','instant','during']
    all_rows=[]
    for i in range(args.rounds):
        for mode in modes[i%3:]+modes[:i%3]:
            row=trial(args.home.resolve(),args.models.resolve(),pcm,mode)
            print(i+1,row,flush=True)
            all_rows.append(row)
    assert len(set(r['check']for r in all_rows))==1
    summary={m:{k:statistics.median(r[k]for r in all_rows if r['mode']==m)
                for k in ('openMs','overlapMs','draftMs','doneMs')}for m in modes}
    report=dict(pcm=hashlib.sha256(pcm).hexdigest(),ms=len(pcm)/32,rounds=args.rounds,
                runtime=hashlib.sha256((args.home/'local.py').read_bytes()).hexdigest(),
                tests=all_rows,median=summary)
    args.cold.write_text(json.dumps(report,indent=2)+'\n',encoding='utf8')
    print(summary)


if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('home',type=Path)
    parser.add_argument('--wav',type=Path)
    parser.add_argument('--models',type=Path)
    parser.add_argument('--rounds',type=int,default=3)
    parser.add_argument('--cold',type=Path)
    if not __debug__:raise RuntimeError('Assertions required')
    run(parser.parse_args())
