"""Pair exact ASR observations, never the postprocessor decisions or scores.

Only accuracy is tested here. Actual speed/resource tests must run without
these bindings. The public recognize entry point decides when to use each
additional observation, including whether to bypass the general editor.
"""
from pathlib import Path
from types import SimpleNamespace
import argparse
import os
import sys
import time

from bench19 import start,runtime,Review


class Reused(Review):
    def __init__(self,w,net,root):
        self.direct=net.transcribe
        original=SimpleNamespace(backend=net.backend,models=net.models,
            decode=lambda wave:self.direct(wave)[0],mandarin=net.mandarin)
        super().__init__(w,original,root)

    def bind(self,pcm,row):
        import hashlib
        assert hashlib.sha256(pcm).hexdigest()==row['key']
        self.raw=pcm
        self.heard=row['heard']
        self.extra=row.get('recovery',{}).get('0',{})
        self.variants=None

    def transcribe(self,pcm):
        if pcm==self.raw:
            return self.heard[0],self.extra or dict(status=0,attempts=1)
        return self.direct(pcm)

    def decode(self,pcm):
        from audio18 import views
        if type(pcm)is bytes:
            if self.variants is None:
                self.variants={}
                for clip,text in zip(views(self.raw),self.heard,strict=True):
                    assert self.variants.setdefault(clip,text)==text
            if pcm in self.variants:
                return self.variants[pcm]
        return super().decode(pcm)


def observe(editor,audio,net,pcm,raw):
    x,y,info=audio.recognize(editor,pcm,net)
    if x!=raw:
        if not info.get('silent'):
            raise ValueError('Changed primary ASR observation')
        # Desktop silence detection itself counts as a change on spoken audio.
        assert not x and not y
    draft=editor.analyze(raw)
    for meta in (draft[1],info):
        if not hasattr(editor._listener,'scorer') or meta.get('incompleteCheck') or any(v for k,v in meta.items() if 'fallback' in k.lower()):
            raise RuntimeError('Incomplete check')
    preview=audio.clean_preview(editor,y,draft=draft if y==raw else None)
    return dict(text=draft[0],auto=y,preview=preview,audit=info,plain=draft[1])


def run(args):
    assert all(os.environ.get(k)!='0' for k in ('MORAI_POLISH_OVERLAP','MORAI_POLISH_SCHEDULE'))
    root=args.model
    editor,audio=start(root)
    from field19 import save,load,data,raw,fingerprint,digest
    from record19 import load_run
    w=args.work
    key=dict(model=editor.config['checkpoint'],files=runtime(root),script=digest(Path(__file__)))
    with audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as net:
        assert 'Vulkan' in net.backend
        speak=Reused(w,net,root)
        # Attach hooks only to this recognizer instance, never the engine class.
        net.transcribe=speak.transcribe
        net.decode=speak.decode
        net.mandarin=speak.mandarin
        print(key,net.backend,editor.semantic.provider.name,flush=True)
        for name in args.panels:
            packet=load_run(w,name,'whole')
            assert packet['backend']==net.backend
            panels=data(w,name)
            heard=[x['heard'] for x in packet['rows']]
            spec=dict(**key,observations=fingerprint(heard),audio=packet['source'],inputs=fingerprint([x[0] for x in heard]))
            path=w/'experiments'/args.name/(name+'.json')
            rows=[]
            if path.exists():
                d=load(path)
                assert d['key']==spec and fingerprint(d['results'])==d['outputs']
                rows=d['results']
            if panels and editor._listener is None:
                editor._listen(net.models,lambda tap:True)
                if not hasattr(editor._listener,'scorer'):
                    raise RuntimeError('Missing time scorer')
            print('start',name,len(rows),'/',len(heard),flush=True)
            t0=time.monotonic()
            for j in range(len(rows),len(heard)):
                pcm=raw(w,panels[j])
                x=heard[j][0]
                speak.bind(pcm,packet['rows'][j])
                rows.append(observe(editor,audio,net,pcm,x))
                if len(rows)%64==0 or len(rows)==len(heard):
                    save(path,dict(key=spec,outputs=fingerprint(rows),results=rows))
                    print(name,len(rows),'windows',speak.calls,speak.hits,round(time.monotonic()-t0,2),flush=True)
            assert len(rows)==len(heard)
        assert runtime(root)==key['files']


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    cli=argparse.ArgumentParser()
    for k in ('work','model','sayit'):
        cli.add_argument(k,type=Path)
    cli.add_argument('name')
    cli.add_argument('panels',nargs='+')
    run(cli.parse_args())
