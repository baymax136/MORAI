"""Bounded, request-local reuse and optional exact-shape CUDA replay.

There is no padding across requests. A graph is warmed on synthetic IDs,
compared with the ordinary encoder and admitted only for that exact shape.
The graph owns its private stream and pool. Only dimensions persist.
"""
from contextlib import contextmanager
from contextvars import ContextVar
import os
import numpy as np
from backend16 import Provider

_ACTIVE=ContextVar('morai19_hidden',default=None)


@contextmanager
def request():
    box={}
    t=_ACTIVE.set(box)
    try:
        yield
    finally:
        box.clear()
        _ACTIVE.reset(t)


class Graph:
    def __init__(self,torch,model,shape):
        self.torch=torch
        self.stream=torch.cuda.Stream()
        self.stream.wait_stream(torch.cuda.current_stream())
        probe=np.arange(1,shape[1]+1,dtype=np.int64).reshape(shape)+80
        probe[0,0],probe[0,-1]=2,3
        with torch.cuda.stream(self.stream):
            self.ids=torch.as_tensor(probe,device='cuda')
            for _ in range(2):
                model.net(self.ids)
            self.graph=torch.cuda.CUDAGraph()
            self.graph.capture_begin(capture_error_mode='thread_local')
            try:
                self.values=model.net(self.ids)
            finally:
                self.graph.capture_end()
        expected=model.run(probe)
        actual=self.run(probe)
        if len(expected)!=len(actual) or not all(np.array_equal(a,b)for a,b in zip(expected,actual)):
            raise ValueError('CUDA shape did not reproduce the encoder')

    def run(self,ids):
        torch=self.torch
        with torch.cuda.stream(self.stream):
            try:
                self.ids.copy_(torch.from_numpy(ids))
                self.graph.replay()
                return tuple(t.float().cpu().numpy()for t in self.values)
            finally:
                self.ids.zero_()
                for t in self.values:
                    t.zero_()


class Reuse(Provider):
    def __init__(self,original):
        super().__init__(original.root,original.cfg,original.threads,original.request)
        self.replay=os.environ.get('MORAI_POLISH_REPLAY')!='0'
        self.graphs={}
        self.seen={}
        self.replays=0
        self.reused=0

    def attempt(self,ids):
        shape=ids.shape
        if not self.replay or shape[0]!=1 or not 4<=shape[1]<=49 or self.device!='cuda':
            return
        if shape not in self.graphs:
            self.seen[shape]=min(4,self.seen.get(shape,0)+1)
            if self.seen[shape]<4 or len(self.graphs)>=20:
                return
        try:
            import torch
            with torch.inference_mode(),torch.cuda.device(self.engine.device):
                if shape not in self.graphs:
                    if torch.cuda.mem_get_info()[0]<7600*1024**2:
                        return
                    self.graphs[shape]=Graph(torch,self.engine,shape)
                data=self.graphs[shape].run(ids)
                if not all(np.isfinite(a).all()for a in data):
                    raise ValueError('CUDA replay failed the finite check')
                self.replays+=1
                return data
        except (ImportError,RuntimeError,OSError,AttributeError,TypeError,ValueError,MemoryError):
            # Unsupported CUDA runtime or insufficient space for capture.
            self.replay=False
            self.graphs.clear()
            return

    def run(self,ids):
        with self.lock:
            box=_ACTIVE.get()
            key=(self,ids.shape,ids.tobytes())if box is not None and ids.shape[0]==1 else None
            if key is not None and key in box:
                self.reused+=1
                return tuple(t.copy()for t in box[key])
            result=self.attempt(ids)
            if result is None:
                result=super().run(ids)
                if self.device!='cuda':
                    self.graphs.clear()
            if key is not None:
                if len(box)>=4:
                    box.pop(next(iter(box)))
                box[key]=tuple(t.copy()for t in result)
            return result


def setup(editor):
    if os.environ.get('MORAI_POLISH_REUSE')=='0':
        return
    model=editor.semantic
    if model.model is None and type(model.provider) is Provider and model.provider.engine is None:
        model.provider=Reuse(model.provider)

