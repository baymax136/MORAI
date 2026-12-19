"""Paired audio replay. References are read only by score19. All per-clip files stay in WORK."""
from pathlib import Path
import argparse,hashlib,sys,time
import numpy as np

NEW='meeting19 net19 read19 switch19 hall19 overlap19 brisk19'.split()
DEV='archive dev19 switchdev fardev briskdev'.split()


def start(root):
    import torch
    torch.set_num_threads(3)
    root=root.resolve(strict=True)
    sys.path[:0]=[str(root),str(root/'model')]
    from polish19 import Editor
    import audio19
    editor=Editor(root/'model',backend='cuda',threads=4)
    editor.warm()
    editor.semantic.load()
    assert editor.semantic.provider.device=='cuda' and editor.edition=='1.9'
    for name in ['audio19','polish19','weights19','audio18','delivery18','text17','spans19','language19']:
        assert Path(sys.modules[name].__file__).resolve().is_relative_to(root),name
    return editor,audio19


def runtime(root):
    from field19 import digest,fingerprint
    files={f.relative_to(root).as_posix():digest(f) for f in sorted(root.rglob('*.py'))
           if f.stem not in ('local','verify19','verify')}
    return fingerprint(files)


class Review:
    """Cache only the exact outputs of the same DLL, GGUF, language and PCM."""
    def __init__(self,work,net,root):
        from audio18 import LIBRARY,WEIGHTS
        from field19 import digest,fingerprint
        self.net=net
        self.models=net.models
        self.path=work/'observations'/'views'
        self.path.mkdir(parents=True,exist_ok=True)
        self.key=fingerprint([LIBRARY,WEIGHTS,net.backend]+[digest(root/'model'/(name+'.py'))
                             for name in ('audio18','language19','native19')]).encode()
        self.calls=0
        self.hits=0

    def read(self,mode,raw):
        from field19 import save,load,fingerprint
        key=hashlib.sha256(self.key+mode.encode()+raw).hexdigest()
        f=self.path/(key+'.json')
        if not f.is_file():
            value=getattr(self.net,mode)(raw)
            save(f,dict(text=value,key=fingerprint([key,value])))
            self.calls+=1
        else:
            self.hits+=1
        obj=load(f)
        assert type(obj['text'])==str and obj['key']==fingerprint([key,obj['text']])
        return obj['text']

    def decode(self,pcm):
        return self.read('decode',pcm)

    def mandarin(self,pcm):
        return self.read('mandarin',pcm)


class Features:
    """Cache entire fp32 posterior arrays after native single-clip inference, never batched."""
    def __init__(self,work,root,editor,models):
        from field19 import digest,fingerprint,load
        from alignment19 import Alphabet
        from audio18 import WEIGHTS
        import torch
        self.editor,self.models=editor,models
        self.alphabet=Alphabet(editor.index)
        self.path=work/'observations'/'track'
        self.path.mkdir(parents=True,exist_ok=True)
        self.concurrency=editor.heads.concurrency is not None
        extra=([load(root/'budget19.json')['tensors']['concurrency']['hash'],
                digest(root/'model'/'speaker19.py'),'concurrency1'] if self.concurrency else [])
        self.key=fingerprint([WEIGHTS,torch.__version__,torch.cuda.get_device_name(),*extra,
                              load(root/'budget19.json')['tensors']['acoustic']['hash']]+
                             [digest(root/'model'/(x+'.py')) for x in ('ctc19','encoder19','weights19')]).encode()

    def __call__(self,pcm):
        from alignment19 import Track
        key=hashlib.sha256(self.key+pcm).digest()
        f=self.path/(key.hex()+'.bin')
        if not f.is_file():
            obs=self.editor.acoustic(self.models,pcm)
            values=(np.concatenate([obs.logp,obs.simultaneous],axis=1) if self.concurrency else obs.logp)
            payload=values.astype('<f4',copy=False).tobytes()
            partial=f.with_suffix('.partial')
            partial.write_bytes(hashlib.sha256(key+payload).digest()+payload)
            partial.replace(f)
            return obs
        header=f.read_bytes()
        payload=header[32:]
        assert header[:32]==hashlib.sha256(key+payload).digest()
        values=np.frombuffer(payload,dtype='<f4').reshape(-1,415 if self.concurrency else 412)
        obs=Track(self.alphabet,values[:,:412])
        if self.concurrency:
            obs.simultaneous=values[:,412:]
            assert np.all((obs.simultaneous>=0)&(obs.simultaneous<=1))
        return obs


def observe(editor,audio,review,listen,pcm,x,heard):
    """Identical text and whole-recording decodes across comparators. No timing comparisons here."""
    packet=dict(id=audio.signature(pcm),heard=heard)
    draft=editor.analyze(x)
    out,info=audio.request(editor,x,pcm,review,initial=x,draft=draft,listener=listen,packet=packet)
    for obj in (info,draft[1]):
        assert not any(v for k,v in obj.items() if 'fallback' in k.lower()),obj
    preview=audio.clean_preview(editor,out,draft=draft if x==out else None)
    return dict(text=draft[0],auto=out,preview=preview,audit=info,plain=draft[1])


def run(args):
    root=args.model
    editor,audio=start(root)
    from field19 import save,load,data,raw,fingerprint,digest
    from record19 import load_run
    w=args.work
    key=dict(model=editor.config['checkpoint'],files=runtime(root),script=digest(Path(__file__)))
    with audio.Recognizer(args.sayit/'runtime-2.2.1',args.sayit) as net:
        assert 'Vulkan' in net.backend
        speak=Review(w,net,root)
        listen=Features(w,root,editor,net.models)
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
            print('start',name,len(rows),'/',len(heard),flush=True)
            t0=time.monotonic()
            for j in range(len(rows),len(heard)):
                pcm=raw(w,panels[j])
                x=heard[j][0]
                rows.append(observe(editor,audio,speak,listen,pcm,x,heard[j]))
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
