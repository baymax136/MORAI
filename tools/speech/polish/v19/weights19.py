"""Fixed disk budget. Decode the lossless byte-plane stream into exact fp16 tensors."""
from pathlib import Path
import hashlib,math,struct,zlib
import numpy as np
from spans19 import Span,CONFIG,FEATURES
import adapter19
from preference19 import CONFIG as CHOICE,shapes as choice_shapes
from sequences19 import CONFIG as JUNCTION,shapes as junction_shapes

NAME='evidence.bin'
BUDGET=244927404
COUNT=2511329
TAPS=(12,16,20,22,24)
READER=dict(ntaps=len(TAPS),hidden=448,per_channel=True,switch=True)
CONFIGURATION={'acoustic':READER,**CONFIG['dual3']}


def shapes(key):
    if key=='acoustic':
        return {'classify.bias':(412,),'classify.weight':(412,448),'mix':(5,1024),
                'project.bias':(448,),'project.weight':(448,1024)}
    if key not in ('context','revision'):
        raise ValueError('Unexpected module')
    d,hidden,depth,labels=CONFIGURATION[key]
    spec={'mix':(3,768)}
    def affine(name,x,y=None):
        spec[name+'.bias']=(x,)
        spec[name+'.weight']=(x,y) if y else (x,)
    affine('input',d,768+FEATURES)
    affine('scale',d)
    for i in range(depth):
        name=f'layers.{i}.'
        spec[name+'bias.weight']=(162,8)
        affine(name+'triplet',3*d,d)
        affine(name+'out',d,d)
        affine(name+'inner',hidden,d)
        affine(name+'outer',d,hidden)
        affine(name+'n1',d)
        affine(name+'n2',d)
    affine('label',labels,d)
    return spec


# A prefix of the high-byte plane uses lossless DEFLATE. Both planes
# contain active coefficients. Only the 20-byte index is not a weight.
MAGIC=b'MRA9'
HEADER=struct.Struct('<4sIIII')
ABSENCE=dict(features=36,hidden=24,outputs=2)
SEPARATE=dict(channels=32,hidden=24,pairs=4)
SPEAKER=dict(channels=128,dilations=[1,2,3])


def concurrency_shapes():
    d=SPEAKER['channels']
    out={'mix':(5,1024),'project.weight':(d,1024),'project.bias':(d,),
         'read.weight':(d,),'read.bias':(d,),'output.weight':(3,d),'output.bias':(3,)}
    for j in range(len(SPEAKER['dilations'])):
        out[f'norm.{j}.weight']=(d,)
        out[f'norm.{j}.bias']=(d,)
        out[f'layers.{j}.weight']=(d,d,3)
        out[f'layers.{j}.bias']=(d,)
    return out


def gru_shapes(out,name,x,h):
    for suffix in ('','_reverse'):
        for key,d in [('ih',x),('hh',h)]:
            out[f'{name}.weight_{key}_l0{suffix}']=(3*h,d)
            out[f'{name}.bias_{key}_l0{suffix}']=(3*h,)


def separate_shapes():
    d=SEPARATE['channels']
    h=SEPARATE['hidden']
    out={'input.weight':(d,28),'input.bias':(d,),'mask.weight':(16,d),'mask.bias':(16,),
         'scale.weight':(d,),'scale.bias':(d,)}
    for j in range(SEPARATE['pairs']*2):
        k=f'layers.{j}.'
        out[k+'norm.weight']=(d,)
        out[k+'norm.bias']=(d,)
        out[k+'merge.weight']=(d,h*2)
        out[k+'merge.bias']=(d,)
        gru_shapes(out,k+'scan',d,h)
    return out


def absence_shapes():
    h=ABSENCE['hidden']
    o=ABSENCE['outputs']
    out={'read.weight':(o,h*2),'read.bias':(o,),'norm.weight':(h*2,),'norm.bias':(h*2,)}
    gru_shapes(out,'first',ABSENCE['features'],h)
    gru_shapes(out,'second',2*h,h)
    return out


MODULES={'concurrency':(SPEAKER,concurrency_shapes),'separate':(SEPARATE,separate_shapes),
         'absence':(ABSENCE,absence_shapes),'choice':(CHOICE,choice_shapes),
         'junction':(JUNCTION,junction_shapes),
         'spoken':(adapter19.CONFIG,adapter19.shapes)}
COUNTS={k:sum(map(math.prod,f().values())) for k,(spec,f) in MODULES.items()}


def layout(extra):
    keys=[]
    i=0
    for k,count in COUNTS.items():
        if i==extra:
            break
        keys.append(k)
        i+=count
    if i!=extra:
        raise ValueError('Unknown coefficient layout')
    return keys


def decode(blob):
    if len(blob)!=COUNT*2:
        raise ValueError('Unexpected bank size')
    if not blob.startswith(MAGIC):
        return blob,b''
    _,n,size,extra,checksum=HEADER.unpack_from(blob)
    total=COUNT+extra
    if not layout(extra) or not 0<size<n<=total or n-size!=HEADER.size+extra*2:
        raise ValueError('Invalid coefficient stream')
    a=HEADER.size
    b=a+size
    engine=zlib.decompressobj()
    try:
        prefix=engine.decompress(blob[a:b],n+1)
    except zlib.error as exc:
        raise ValueError('Corrupt coefficient stream') from exc
    if not engine.eof or engine.unused_data or len(prefix)!=n:
        raise ValueError('Truncated or oversized coefficient stream')
    result=bytearray(total*2)
    result[1::2]=prefix+blob[b:b+total-n]
    result[::2]=blob[b+total-n:]
    if zlib.crc32(result)!=checksum:
        raise ValueError('Incorrect coefficient checksum')
    return bytes(result[:COUNT*2]),bytes(result[COUNT*2:])


def unpack(raw):
    result={}
    offset=0
    for kind in layout(len(raw)//2):
        result[kind]=module={}
        for name,shape in sorted(MODULES[kind][1]().items()):
            count=math.prod(shape)
            part=np.frombuffer(raw,dtype='<f2',count=count,offset=offset).reshape(shape)
            if not np.isfinite(part).all():
                raise ValueError('Nonfinite '+kind+' weights')
            module[name]=part.astype(np.float32)
            offset+=count*2
    if offset!=len(raw):
        raise ValueError('Unexpected tensor layout')
    return result


def arrays(blob):
    blob,_=decode(blob)
    if len(blob)!=COUNT*2:
        raise ValueError('Invalid fp16 data length')
    weights={}
    offset=0
    for name in CONFIGURATION:
        weights[name]=values={}
        for k,shape in sorted(shapes(name).items()):
            n=math.prod(shape)
            a=np.frombuffer(blob,dtype='<f2',offset=offset,count=n)
            if not np.isfinite(a).all():
                raise ValueError('Invalid fp16 coefficients')
            values[k]=a.reshape(shape).astype(np.float32)
            offset+=n*2
    if offset!=len(blob):
        raise ValueError('Inconsistent tensor layout')
    return weights


class Heads:
    def __init__(self,folder,config):
        if config.get('bytes')!=BUDGET or sum(config['sizes'].values())!=BUDGET:
            raise ValueError('Unexpected MORAI-Polish size')
        blob=(Path(folder)/NAME).read_bytes()
        if hashlib.sha256(blob).hexdigest()!=config['files'][NAME]:
            raise ValueError('Invalid model file '+NAME)
        data,additional=decode(blob)
        self.extensions=unpack(additional)
        self.concurrency=self.extensions.get('concurrency')
        self.separate=self.extensions.get('separate')
        self.absence=self.extensions.get('absence')
        self.choice=self.extensions.get('choice')
        self.junction=self.extensions.get('junction')
        adaptation='-'.join([*CONFIGURATION,*self.extensions])
        if bool(self.extensions)!=(config.get('stage')=='concurrent') or config.get('adaptation')!=adaptation:
            raise ValueError('Mismatched head layout')
        model=arrays(data)
        self.acoustic=model.pop('acoustic')
        self.text={k:Span(v,CONFIGURATION[k]) for k,v in model.items()}
        if 'spoken' in self.extensions:
            updated=adapter19.adapted(model['revision'],self.extensions['spoken'])
            self.text['spoken']=Span(updated,CONFIGURATION['revision'])
