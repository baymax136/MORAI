"""Author the inference bundle from the *released* 1.5 graph. No second CUDA copy."""
from pathlib import Path
from hashlib import sha256
import zlib,json,sys,shutil
import onnx
from onnx import helper,TensorProto
import numpy as np

def read(f):return json.loads(f.read_text('utf8'))
def write(f,o):f.write_text(json.dumps(o,ensure_ascii=False,indent=2),'utf8')
def sha(p):return sha256(p.read_bytes()).hexdigest()
def pack(folder,old):
    parent=old/'model'
    config=read(parent/'generator.json')
    assert (config['version'],config['bytes'])==('1.5',249850996)
    for k,digest in config['files'].items():
        assert sha(parent/k)==digest,k
    assert sha(parent/'context.onnx')=='69e7f9bb4c57e40a203631297e836b57c9fed46821f548e5566710f796f14689'
    folder.mkdir(exist_ok=True,parents=True)
    for f in parent.iterdir():
        if f.name in ('context.onnx','generator.json','verify.py','README.md','NOTICE.txt'):continue
        if f.is_file():shutil.copyfile(f,folder/f.name)
    model=onnx.load(parent/'context.onnx')
    g=model.graph
    nodes={n.name:n for n in g.node}
    producers={o:n for n in g.node for o in n.output}
    inits={t.name:t for t in g.initializer}
    for level in (3,7,11):
        name=nodes[f'/layers.{level}/l2/LayerNormalization'].output[0]
        g.output.append(helper.make_tensor_value_info(name,TensorProto.FLOAT,['batch','length',768]))
    onnx.checker.check_model(model)
    raw=model.SerializeToString()
    tensors={}
    def locate(k):
        t=inits[k]
        buf=t.raw_data
        shape=list(t.dims)
        kind={1:'<f4',10:'<f2',3:'i1'}[t.data_type]
        assert buf and len(buf)==np.prod(shape)*np.dtype(kind).itemsize
        offset=raw.find(buf)
        assert offset>=0
        return [offset,shape,kind]
    for k in inits:
        if not k.startswith('packed'):tensors[k]=dict(data=locate(k))
    for k in ('position','word.weight'):
        tensors[k]=dict(data=locate(producers[k].input[0]))
    for key,node in nodes.items():
        if node.op_type!='MatMul' or not any(key.endswith('/'+m+'/MatMul') for m in ('qkv','att','ff','down','transform')):continue
        pname=key.split('/')[1:-1]
        scale=producers[node.input[1]]
        assert scale.op_type=='DequantizeLinear' and not any(inits[scale.input[2]].raw_data)
        tensors['.'.join(pname)+'.weight']=dict(data=locate(scale.input[0]),scale=locate(scale.input[1]),
            axis=next(a.i for a in scale.attribute if a.name=='axis'),transpose=True)
    assert len(tensors)==153,len(tensors)
    # Both backends verify these bytes. CPU uses ORT, CUDA reads only dense tensors.
    packed=folder/'context.onnx.z'
    packed.write_bytes(zlib.compress(raw,2))
    write(folder/'layout.json',dict(size=len(raw),sha256=sha256(raw).hexdigest(),tensors=tensors))
    config['parent']=config['checkpoint']
    config['version']='1.6'
    del config['sizes']['context.onnx']
    del config['files']['context.onnx']
    for name in ['context.onnx.z','layout.json']:
        config['files'][name]=sha(folder/name)
        config['sizes'][name]=(folder/name).stat().st_size
    config['bytes']=sum(config['sizes'].values())
    config['adaptation']='gaps'
    config.pop('checks',None)
    write(folder/'generator.json',config)
    print(len(raw),packed.stat().st_size,config['bytes'],len(tensors))
if __name__=='__main__':pack(*map(Path,sys.argv[1:]))
