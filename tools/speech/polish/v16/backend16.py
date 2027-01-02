"""Shared CPU/CUDA graph loader. Callers may require CUDA or allow a CPU fallback."""
import json,hashlib,threading,zlib
from pathlib import Path
import numpy as np
import onnxruntime as ort

def read_asset(folder,cfg,name):
    raw=(folder/name).read_bytes()
    if hashlib.sha256(raw).hexdigest()!=cfg['files'][name]:
        raise ValueError('Model file mismatch '+name)
    return raw

def graph(folder,cfg):
    meta=json.loads(read_asset(folder,cfg,'layout.json'))
    if not 0<meta['size']<=100_000_000:raise ValueError('Bad model size')
    buf=zlib.decompressobj()
    raw=buf.decompress(read_asset(folder,cfg,'context.onnx.z'),meta['size']+1)
    if (len(raw)!=meta['size'] or not buf.eof or buf.unused_data or
            hashlib.sha256(raw).hexdigest()!=meta['sha256']):
        raise ValueError('Corrupted context model')
    return raw,meta

class Provider:
    def __init__(self,root,cfg,threads,backend='auto'):
        if backend not in ('auto','cuda','cpu'):raise ValueError('Choose auto, cuda or cpu')
        self.request=backend
        self.root,self.cfg,self.threads=Path(root),cfg,threads
        self.device='unloaded'
        self.name=''
        self.engine=None
        self.failures=0
        self.lock=threading.RLock()

    def cpu(self,raw):
        opts=ort.SessionOptions()
        opts.intra_op_num_threads=self.threads
        opts.inter_op_num_threads=1
        opts.add_session_config_entry('session.intra_op.allow_spinning','0')
        self.engine=ort.InferenceSession(raw,opts,providers=['CPUExecutionProvider'])
        self.name='ONNX Runtime'
        self.device='cpu'

    def load(self):
        if self.engine is not None:return self
        with self.lock:
            if self.engine is not None:return self
            raw,spec=graph(self.root,self.cfg)
            off,shape,dtype=spec['tensors']['word.weight']['data']
            if shape!=[7374,768] or dtype!='<f2':raise ValueError('Bad vocabulary matrix')
            self.table=np.frombuffer(raw,dtype,count=np.prod(shape),offset=off).reshape(shape).astype(np.float32)
            if self.request!='cpu':
                try:
                    from cuda16 import CUDA
                    self.engine=CUDA(raw,spec,7374)
                    self.name=self.engine.name
                    self.device='cuda'
                    return self
                except (OSError,RuntimeError,ImportError,AttributeError,TypeError):
                    if self.request=='cuda':raise
                    self.failures+=1
            self.cpu(raw)
        return self

    def run(self,ids):
        with self.lock:
            self.load()
            if self.device=='cuda':
                try:
                    data=self.engine.run(ids)
                    if not all(np.isfinite(a).all() for a in data):raise RuntimeError('Non-finite CUDA result')
                    return data
                except (OSError,RuntimeError):
                    if self.request=='cuda':raise
                    self.failures+=1
                    self.engine=None
                    self.cpu(graph(self.root,self.cfg)[0])
            return self.engine.run(None,{'ids':ids})
