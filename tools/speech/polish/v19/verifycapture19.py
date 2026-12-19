"""Offline desktop protocol tests. Never enumerate or open a microphone."""
import io,json,sys,importlib.util,base64,wave
from pathlib import Path
from types import SimpleNamespace as NS
from unittest.mock import patch


def load(home):
    spec=importlib.util.spec_from_file_location('preview_worker',home/'local.py')
    m=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


def verify(home):
    if not __debug__:raise ValueError('Assertions required')
    sys.path[:0]=[str(home),str(home/'model')]
    m=load(home)
    checks=0
    def header(**msg):
        return (json.dumps(msg,ensure_ascii=False)+'\n').encode()
    class Worker:
        device='test'
        def start(self):
            pass
        def request(self,payload,progress):
            if payload.get('reject'):raise m.RequestError('request','格式错误')
            return dict(count=len(payload.get('_localAudio',b'')),id=payload.get('id'))
    def run(bs,preview=True):
        nonlocal checks
        output=io.BytesIO()
        with patch.object(sys,'stdin',NS(buffer=io.BytesIO(bs))),patch.object(sys,'stdout',NS(buffer=output)):
            m.serve(Worker(),preview)
        replies=[json.loads(line)for line in output.getvalue().splitlines()]
        if preview:
            assert replies.pop(0)==dict(ready=True,device='test')
        checks+=1
        return replies
    nxt=header(id=5)
    good=dict(count=0,id=5)
    for size in (9600,9602,32000,9599998,9600000):
        # Embedded line breaks and JSON-shaped bytes belong to the audio.
        body=(nxt*(size//len(nxt)+1))[:size]
        truth=header(samples16Bytes=size,id=7)
        assert run(truth+body+nxt)==[dict(count=size,id=7),good]
        replies=run(truth+body[:-1])
        assert len(replies)==1 and replies[0]['code']=='audio'
    for invalid in (-1,True,None,0.0,'96',9598,9601,9600001,9600002,[],{}):
        replies=run(header(samples16Bytes=invalid)+nxt)
        assert len(replies)==1 and replies[0]['code']=='audio'
    for bad in (b'{\n',b'\x80\n',header(_localAudio='not audio')):
        bad_reply=run(bad+nxt)
        assert len(bad_reply)==1 and bad_reply[0]['error']
    # Protocol remains usable after an inference error with a valid body.
    a,b=run(header(samples16Bytes=9600,reject=True)+bytes(9600)+nxt)
    assert a['error'] and b==good
    for junk in (b'{\n',header(samples16Bytes=9600)):
        a,b=run(junk+nxt,False)
        assert a['error']and b==good
    session=object.__new__(m.Session)
    session.args=NS(preview=True)
    session.selection=None
    pcm=bytes(list(range(256))*125)
    session.playback=(m._MEMORY,m.playback_key(pcm))
    args=dict(operation='excerpt',startMs=0,endMs=1000,_localAudio=pcm)
    out=session.request(args)
    with wave.open(io.BytesIO(base64.b64decode(out['audio'])))as sample:
        assert sample.getframerate()==16000 and sample.readframes(16000)==pcm
    checks+=1
    for bad in (dict(_localAudio=pcm[:-1]+b'\0'),dict(_localAudio=pcm[:-2]),dict(_localAudio=''),
                dict(_localAudio=None),dict(startMs=False),dict(endMs=1001),
                dict(channel=1),dict(slow=0),dict(_localAudio=bytearray(pcm))):
        try:session.request({**args,**bad})
        except m.RequestError:checks+=1
        else:raise AssertionError('Unbound playback')
    session.args.preview=False
    for bad in (args,dict(_localAudio=pcm)):
        try:session.request(bad)
        except m.RequestError:checks+=1
        else:raise AssertionError('Non-preview accepted PCM')
    print('Capture protocol',checks,'passed without a microphone.')
    return checks


if __name__=='__main__':
    verify(Path(sys.argv[1]).resolve())

