"""Verify an exported policy against the frozen parent and each trained tensor."""
from pathlib import Path
import argparse,json,sys,hashlib
import numpy as np


def compare(src,home):
    sys.path[:0]=[str(home),str(home/'model')]
    import onnxruntime as ort
    from codec import split
    from cadence import inputs
    from framepack19 import verified,graph,unpack,sha,SHA,BUDGET,BANK,GRAPH,decode
    from field19 import digest,fingerprint,load
    a,b=src/'model',home/'model'
    cfg=load(b/'generator.json')
    budget=load(home/'budget19.json')
    old=load(a/'generator.json')
    assert cfg['checkpoint']==budget['checkpoint']==fingerprint(cfg['files'])
    assert cfg['sizes']==budget['sizes'] and cfg['files']==budget['files']
    assert sum(cfg['sizes'].values())==BUDGET==old['bytes']
    lexical=bool(cfg.get('acousticReader'))
    sources={'listen.onnx'}
    added={BANK,GRAPH}
    if lexical:
        import sonicpack19 as sonic
        sources.add('generate.onnx')
        added.update((sonic.BANK,sonic.GRAPH))
    extra_head='coverage' in cfg
    more=[]
    additional=0
    if extra_head:
        import coverhead19 as cover
        assert lexical and cfg['coverage']==cover.FORMAT
        added.add(cover.NAME)
        more.append('coverage')
    for name,size in cfg['sizes'].items():
        assert size==(b/name).stat().st_size
    for name,val in cfg['files'].items():
        assert digest(b/name)==val
        if name not in added:
            assert digest(a/name)==val
    assert not any((b/name).exists() for name in sources)
    assert set(old['sizes'])-set(cfg['sizes'])==sources
    assert set(cfg['sizes'])-set(old['sizes'])==added
    raw=graph(b,cfg)
    assert raw==(a/'listen.onnx').read_bytes()
    assert sha(raw)==SHA==budget['listen']['original']
    bank=verified(b,cfg,BANK)
    modules=unpack(bank,cfg['refinements'])
    for k,v in modules.items():
        obj=budget['tensors'][k]
        binary=b''.join(t.astype('<f2').tobytes() for _,t in sorted(v.items()))
        assert sha(binary)==obj['hash'] and len(binary)==obj['size']
    def fail(fn,*args):
        try:fn(*args)
        except ValueError:return
        raise AssertionError('Invalid stream was accepted')
    packed=(b/GRAPH).read_bytes()
    for i in (1,4,9,13,18,len(packed)//2,len(packed)-1):
        damaged=bytearray(packed)
        damaged[i]^=64
        fail(decode,damaged)
    for z in [bank[2:],bank+b'\x00\x00',b'\x00\x7c'+bank[2:]]:
        fail(unpack,z,cfg['refinements'])
    extra=None
    if lexical:
        extra=sonic.graph(b,cfg)
        assert extra==(a/'generate.onnx').read_bytes()
        assert sha(extra)==sonic.SHA==budget['generate']['original']
        tensor=sonic.verified(b,cfg,sonic.BANK)
        symbols,early=sonic.unpack(tensor)
        obj=budget['tensors']['early']
        v=symbols[2:].encode('utf-16-le')
        assert sha(v)==obj['inventory']['sha256'] and len(v)==obj['inventory']['bytes']
        data=b''.join(z.astype('<f2').tobytes()for _,z in sorted(early.items()))
        assert sha(data)==obj['hash'] and len(data)==obj['size'] and v+data==tensor
        if extra_head:
            head=sonic.verified(b,cfg,cover.NAME)
            tensors=cover.unpack(head)
            check=budget['tensors']['coverage']
            assert sha(head)==check['hash'] and check['size']==len(head)==2*check['count']
            assert head==b''.join(z.astype('<f2').tobytes() for _,z in sorted(tensors.items()))
            additional=len(head)
            for sample in [head[2:],head+b'\x00',b'\x00\x7c'+head[2:],head[:-2]+b'\x00\xfe']:
                fail(cover.unpack,sample)
            fail(sonic.verified,b,dict(cfg,coverage='unregistered'),cover.NAME)
            fail(sonic.verified,b,dict(cfg,sizes=dict(cfg['sizes'],**{cover.NAME:additional+1})),cover.NAME)
            fail(sonic.verified,b,dict(cfg,files=dict(cfg['files'],**{cover.NAME:'0'*64})),cover.NAME)
        assert budget['generate']['saving']==len(tensor)+additional
        binary=(b/sonic.GRAPH).read_bytes()
        for i in (2,4,8,12,16,22,len(binary)//2,len(binary)-2):
            bad=bytearray(binary)
            bad[i]^=32
            fail(sonic.decode,bad)
        for sample in [tensor[2:],tensor+b'\x01',b'\0\0'+tensor[2:],tensor[:-2]+b'\0\x7c',tensor[2:4]+tensor[2:]]:
            fail(sonic.unpack,sample)
        fail(decode,binary)
        fail(sonic.decode,packed)
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=2
    opts.inter_op_num_threads=1
    opts.add_session_config_entry('session.intra_op.allow_spinning','0')
    def session(z):return ort.InferenceSession(z,opts,providers=['CPUExecutionProvider'])
    ref=session(str(a/'listen.onnx'))
    packed=session(raw)
    if lexical:
        gen0,gen1=session(str(a/'generate.onnx')),session(extra)
    vocab=load(b/'vocab.json')
    texts=['嗯，是我。','同学借我一本书，不，是我借给同学两本书。','请提醒我明天上午出发，不对，后天下午出发。','我先去买菜，天气不太好，可能要迟一会儿回来。']
    n=0
    rng=np.random.default_rng(190038)
    words=[]
    for s in texts:
        v,p=split(s)
        words.append((v,p,[None]*len(v)))
    for length in (1,2,3,5,10,15,20,32,47,63,79,90):
        for _ in range(4):
            v=rng.choice(list('东西南北方没有收到消息先走然后我是说不对改口预约机器夏天清单'),length).tolist()
            p=rng.choice(['','','','，','。','？'],length).tolist()
            gap=rng.integers(0,2500,length).tolist()
            words.append((v,p,gap))
    for row in words:
        feed=dict(features=np.array([inputs(*row,vocab)],dtype='int64'))
        left=ref.run(None,feed)
        right=packed.run(None,feed)
        for x,y in zip(left,right,strict=True):
            assert x.dtype==y.dtype and x.shape==y.shape and np.array_equal(x,y)
        if lexical:
            mem,mask,_=left
            history=np.zeros((1,1+n%4),np.int64)
            intent=dict(memory=mem,mask=mask,history=history,roles=np.zeros_like(history))
            for x,y in zip(gen0.run(None,intent),gen1.run(None,intent),strict=True):
                assert x.dtype==y.dtype and x.shape==y.shape and np.array_equal(x,y)
        n+=1
    return dict(checkpoint=cfg['checkpoint'],size=cfg['bytes'],compared=n,graph=SHA,
                decoderCompared=n if lexical else 0,decoderGraph=sonic.SHA if lexical else None,
                additional=additional+len(bank)+(len(tensor)if lexical else 0),heads=list(modules)+(['early']if lexical else [])+more,
                damageTests=32 if extra_head else 25 if lexical else 10,provider=ort.__version__)


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    root,home=map(Path,sys.argv[1:3])
    print(json.dumps(compare(root,home),ensure_ascii=False))

