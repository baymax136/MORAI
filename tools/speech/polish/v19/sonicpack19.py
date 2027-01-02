"""Second lossless graph and early Qwen3-ASR frame-level Mandarin verifier.

The ordered character inventory is part of the model byte count. No extra
system dictionaries, lookup services, pickle files or weights are loaded.
"""
from pathlib import Path
from copy import copy
import math
import numpy as np
import framepack19 as store

GRAPH='generate.onnx.z'
BANK='lexical.bin'
SIZE=52181237
SHA='8fd1d0f29e719478eaa176167ea4bd2957eda63b8d0f47724f586a23e60fcc87'
MAGIC=b'MRG\x19'
CODES=1278
BANK_SIZE=3351668


def decode(buf):
    return store.decode(buf,size=SIZE,sha0=SHA,magic=MAGIC)


def verified(root,config,key):
    sizes={BANK:BANK_SIZE,GRAPH:SIZE-BANK_SIZE}
    if 'coverage' in config:
        import coverhead19
        if config['coverage']!=coverhead19.FORMAT:
            raise ValueError('Unsupported acoustic evidence')
        sizes[coverhead19.NAME]=coverhead19.SIZE
        sizes[GRAPH]-=coverhead19.SIZE
    size=sizes[key]
    path=Path(root)/key
    if (config.get('acousticReader')!='dual-ctc-early' or path.stat().st_size!=size
            or config['sizes'].get(key)!=size):
        raise ValueError('Unexpected lexical reader asset')
    buf=path.read_bytes()
    if len(buf)!=size or store.sha(buf)!=config['files'][key]:
        raise ValueError('Bad lexical reader checksum')
    return buf


def graph(root,config):
    return decode(verified(root,config,GRAPH))


def shapes():
    spec={'mix':(5,1024)}
    def linear(key,a,b=None):
        spec[key+'.bias']=(a,)
        spec[key+'.weight']=(a,b) if b else (a,)
    linear('proj',384,1024)
    linear('norm',384)
    linear('out',384)
    for j in range(2):
        base=f'blocks.{j}.'
        spec[base+'amp']=(384,)
        spec[base+'kernel.weight']=(384,1,5)
        spec[base+'kernel.bias']=(384,)
        linear(base+'scale',384)
        linear(base+'up',400,384)
        linear(base+'down',384,400)
    linear('phone',412,384)
    linear('han',1280,384)
    return spec


def unpack(buf):
    if len(buf)!=BANK_SIZE:
        raise ValueError('Bad lexical reader length')
    codes=np.frombuffer(buf,'<u2',CODES)
    if codes.min()<0x4e00 or codes.max()>0x9fff or len(np.unique(codes))!=CODES:
        raise ValueError('Invalid character inventory')
    symbols='_*'+''.join(map(chr,codes))
    weights={}
    pos=2*CODES
    for name,shape in sorted(shapes().items()):
        n=math.prod(shape)
        p=np.frombuffer(buf,'<f2',n,offset=pos).reshape(shape)
        if not np.isfinite(p).all():
            raise ValueError('Nonfinite lexical weight')
        weights[name]=p.astype('f')
        pos+=2*n
    if pos!=len(buf):
        raise ValueError('Unexpected lexical weight')
    return symbols,weights


def bind(editor):
    symbols,values=unpack(verified(editor.folder,editor.config,BANK))
    editor.early=(symbols,values)
    if 'coverage' in editor.config:
        import coverhead19
        editor.coverage=coverhead19.unpack(verified(editor.folder,editor.config,coverhead19.NAME))


class Acoustic:
    """Use an immutable shallow view of the existing encoder. No new backbone."""
    def __init__(self,tap,params):
        import torch
        from phoneread19 import LEVELS,CONFIG,Early
        self.symbols,values=params
        self.alphabet=tap.alphabet
        self.tower=copy(tap.extract)
        self.tower.levels=LEVELS
        self.model=Early(**CONFIG)
        self.model.load_state_dict({k:torch.from_numpy(v)for k,v in values.items()},strict=True)
        self.model.to(self.tower.device).eval()

    def read(self,waves):
        """Short same-length counterfactuals, with one unpadded timing grid."""
        import torch
        from alignment19 import Track
        if not 1<=len(waves)<=10 or len(set(map(len,waves)))!=1:
            raise ValueError('Expected equal duration')
        with torch.inference_mode():
            frames=torch.stack(self.tower.batch(waves))
            p,g=self.model(frames)
            p=p.log_softmax(-1).cpu().numpy()
            g=g.log_softmax(-1).cpu().numpy()
            return [(Track(self.alphabet,v),z) for v,z in zip(p,g,strict=True)]


def get(tap,editor):
    # Caller is inside Editor._listen's reentrant lock.
    if not hasattr(tap,'early'):
        tap.early=Acoustic(tap,editor.early)
    return tap.early

