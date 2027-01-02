"""Make room for actual FP16 additions by losslessly coding a prefix of listen.onnx."""
from pathlib import Path
import json,zlib,sys,hashlib
from safetensors.numpy import load_file
import numpy as np
from field19 import digest,save,load,fingerprint
from framepack19 import sha,MAGIC,HEAD,SIZE,SHA,GRAPH,BANK,LIMIT,BUDGET,TURN,RANK,decode,unpack,schema
from timehead19 import CONFIG

BASE='48ef995e0b4e8dc361eb3108df6d19b1f6da4c1cc1d99df35fba0786791f250a'
SOURCE='listen.onnx'


def encode(buf,space,*,size=SIZE,sha0=SHA,magic=MAGIC,graph=GRAPH):
    """Find an exact, non-padded byte count. Every remaining byte is ONNX data."""
    if not 0<space<=LIMIT or len(buf)!=size or sha(buf)!=sha0:
        raise ValueError('Wrong source or output budget')
    opt=6,zlib.DEFLATED,15,9,zlib.Z_HUFFMAN_ONLY
    obj=zlib.compressobj(*opt)
    out=bytearray()
    step=2**16
    raw=memoryview(buf)
    hit=None
    pos=0
    while pos<size:
        end=min(size,pos+step)
        nxt=obj.copy()
        chunk=nxt.compress(raw[pos:end])
        overhead=len(nxt.copy().flush())+len(out)+len(chunk)+HEAD.size
        if end-overhead>=space:
            break
        pos=end
        out+=chunk
        obj=nxt
    if pos==size:
        raise ValueError('Insufficient lossless savings')
    def attempt(n):
        z=obj.copy()
        suffix=z.compress(raw[pos:n])+z.flush()
        delta=n-HEAD.size-len(out)-len(suffix)-space
        return delta,suffix
    lo,hi=pos,end
    while lo<=hi:
        mid=(lo+hi)//2
        d,suffix=attempt(mid)
        if not d:
            hit=mid,suffix
            break
        if d>0:hi=mid-1
        else:lo=mid+1
    # Dynamic DEFLATE tables make the saving slightly nonmonotonic.
    if hit is None:
        for i in range(1,2049):
            for n in (hi-i,lo+i):
                if pos<=n<=end:
                    d,suffix=attempt(n)
                    if not d:
                        hit=n,suffix
                        break
            if hit:break
    if hit is None:raise ValueError('No exact graph boundary')
    n,suffix=hit
    out+=suffix
    packed=len(out)
    out+=raw[n:]
    data=HEAD.pack(magic,n,packed,zlib.crc32(out))+out
    assert len(data)==size-space and decode(data,size=size,sha0=sha0,magic=magic)==buf
    return data,dict(file=graph,original=sha0,size=size,encoded=sha(data),bytes=len(data),
                     saving=space,header=HEAD.size,compressed=packed,prefix=n,library=zlib.ZLIB_RUNTIME_VERSION,
                     level=opt[0],strategy=opt[-1],roundTrip=True)


def module(root,key):
    meta=load(root/'train.json')
    if key in ('turn','dialog','fluent'):
        kind,=[key for key,cfg in TURN.items() if list(cfg)==meta['config']]
        file=root/'head.safetensors'
    elif key in ('timing','repeatTiming'):
        assert meta['config']==CONFIG
        kind,file='clock-v1',root/'clock.safetensors'
    elif key=='candidate':
        assert meta['config']==RANK
        kind,file='lexical-v1',root/'score.safetensors'
    else:raise KeyError(key)
    assert meta['weights']==digest(file)
    raw=load_file(str(file))
    size=sum(z.size for z in raw.values())
    assert size==meta.get('params',meta.get('parameters'))
    assert all(z.dtype==np.dtype('<f2') and np.isfinite(z).all()for z in raw.values())
    blob=b''.join(raw[k].tobytes()for k in sorted(raw))
    return kind,raw,dict(size=len(blob),count=size,hash=sha(blob),checkpoint=meta['weights'],selected=meta['selected'])


def assemble(sources):
    spec={}
    values={}
    metrics={}
    for name,location in sources.items():
        spec[name],values[name],metrics[name]=module(location,name)
    raw=bytearray()
    for name,dims in schema(spec):
        a=values[name]
        assert dims=={k:v.shape for k,v in a.items()}
        raw+=b''.join(a[k].tobytes() for k in sorted(a))
    assert len({z['checkpoint']for z in metrics.values()})==len(sources)
    restored=unpack(raw,spec)
    for name,tensors in values.items():
        assert set(tensors)==set(restored[name])
        for k,a in tensors.items():
            assert a.tobytes()==restored[name][k].astype('<f2').tobytes()
    return spec,bytes(raw),metrics


def add(src,home,sources,*,early=None):
    folder=home/'model'
    cfg=load(folder/'generator.json')
    budget=load(home/'budget19.json')
    assert cfg['checkpoint']==BASE==budget['checkpoint']==fingerprint(cfg['files'])
    assert cfg['files']==budget['files'] and digest(src/'model'/SOURCE)==SHA==cfg['files'][SOURCE]
    assert cfg['sizes']==budget['sizes'] and cfg['sizes'][SOURCE]==SIZE
    assert not any((folder/name).exists()for name in (SOURCE,GRAPH,BANK))
    spec,bank,metrics=assemble(sources)
    graph,encoding=encode((src/'model'/SOURCE).read_bytes(),len(bank))
    (folder/GRAPH).write_bytes(graph)
    (folder/BANK).write_bytes(bank)
    cfg['refinements']=spec
    for key in ('files','sizes'):
        del cfg[key][SOURCE]
        for name in (GRAPH,BANK):
            cfg[key][name]=digest(folder/name) if key=='files' else (folder/name).stat().st_size
        budget[key]=cfg[key]
    if early:
        from packsonic19 import merge
        merge(src,folder,cfg,budget,*early)
    assert cfg['bytes']==sum(cfg['sizes'].values())==BUDGET
    assert all(digest(folder/key)==signature for key,signature in cfg['files'].items())
    cfg['checkpoint']=budget['checkpoint']=fingerprint(cfg['files'])
    budget.update(previousCheckpoint=BASE,listen=encoding,refinements=spec)
    budget['tensors'].update(metrics)
    text=json.dumps(cfg,ensure_ascii=False,separators=(',',':'))
    (folder/'generator.json').write_text(text,'utf8',newline='\n')
    budget['metadata'][-1]=(folder/'generator.json').stat().st_size
    save(home/'budget19.json',budget)
    print('packed',len(bank),encoding['prefix'],cfg['checkpoint'],flush=True)
    return budget


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Checks required')
    work=Path(sys.argv[1])
    raw=(work/'releaseCore/model'/SOURCE).read_bytes()
    for n in map(int,sys.argv[2:]):
        print(encode(raw,n)[1],flush=True)

