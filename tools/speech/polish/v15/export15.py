"""Storage-only weight compression. Both networks still run with float32 arithmetic."""
import json,hashlib,shutil,sys
from pathlib import Path
import numpy as np
import torch
import onnx
from onnx import numpy_helper as nh,helper,TensorProto
import onnxruntime as ort
from net15 import Corrector
from safetensors.torch import load_file

def sha(path):return hashlib.sha256(path.read_bytes()).hexdigest()
def read(path):return json.loads(path.read_text('utf8'))
def write(path,row):path.write_text(json.dumps(row,ensure_ascii=False,indent=2),'utf8')

def compact(src,dst,int8):
    model=onnx.load(src)
    graph=model.graph
    new=[]
    nodes=[]
    shared=next((t for t in graph.initializer if t.name=='word.weight'),None)
    for i,t in enumerate(graph.initializer):
        if t.data_type!=TensorProto.FLOAT or len(t.dims)!=2 or np.prod(t.dims)<4096:
            new.append(t)
            continue
        x=nh.to_array(t)
        tag='packed'+str(i)
        if int8 and shared is not None and list(t.dims)==list(reversed(shared.dims)) and np.array_equal(x.T,nh.to_array(shared)):
            nodes.append(helper.make_node('Transpose',[shared.name],[t.name],perm=[1,0]))
        elif int8 and t.name not in ('word.weight','position') and not t.name.startswith('onnx::Add'):
            axis=int(x.shape[1]>x.shape[0])
            scales=np.maximum(np.abs(x).max(axis=1-axis)/127,1e-9).astype('float32')
            q=np.rint(x/np.expand_dims(scales,axis=1-axis)).clip(-127,127).astype('int8')
            new.extend([nh.from_array(q,tag),nh.from_array(scales,tag+'_s'),nh.from_array(np.zeros_like(scales,dtype='int8'),tag+'_z')])
            nodes.append(helper.make_node('DequantizeLinear',[tag,tag+'_s',tag+'_z'],[t.name],axis=axis))
        else:
            half=x.astype('float16')
            if not np.isfinite(half).all():raise ValueError('float overflow')
            new.append(nh.from_array(half,tag))
            nodes.append(helper.make_node('Cast',[tag],[t.name],to=TensorProto.FLOAT))
    del graph.initializer[:]
    graph.initializer.extend(new)
    seq=nodes+list(graph.node)
    del graph.node[:]
    graph.node.extend(seq)
    onnx.checker.check_model(model)
    onnx.save(model,dst)

def probe(net,path,vocab):
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=4
    backend=ort.InferenceSession(str(path),opts,providers=['CPUExecutionProvider'])
    rows=[]
    for n,t in ((1,8),(3,27),(1,94)):
        ids=torch.randint(5,len(vocab),(n,t))
        ids[:,0]=2
        ids[:,-1]=3
        ids[0,4]=4
        if n>1:
            ids[-1,9:]=0
            ids[-1,8]=3  # every input, including padded rows, must end with [SEP]
        logits=net(ids).numpy()
        pred=backend.run(None,{'ids':ids.numpy()})[0]
        delta=np.abs(logits-pred)
        print('probe',n,t,float(delta.mean()),float(delta.max()),flush=True)
        assert logits.shape==pred.shape and np.isfinite(pred).all() and delta.mean()<.5
        rows.append(dict(shape=[n,t],mae=float(delta.mean()),peak=float(delta.max())))
    return rows
@torch.no_grad()
def export(w,old,output,stage):
    torch.manual_seed(15)
    torch.set_num_threads(4)
    output.mkdir(exist_ok=True,parents=True)
    base=old/'model'
    cfg=read(base/'generator.json')
    assert cfg['version']=='1.4' and cfg['bytes']==252498380
    for k,s in cfg['files'].items():
        if sha(base/k)!=s:raise ValueError('Unexpected parent: '+k)
    for f in base.iterdir():
        if f.is_file() and f.suffix in ['.mjs','.py','.gz','.json','.txt','.LICENSE','.md','.onnx'] and f.name not in ['generate.onnx','listen.onnx','generator.json','verify.py']:
            shutil.copyfile(f,output/f.name)
    for f in ['generate.onnx','listen.onnx']:
        compact(base/f,output/f,False)
    file=w/(stage+'.safetensors')
    meta=read(w/(stage+'.json'))
    if sha(file)!=meta['sha256']:raise ValueError('Checkpoint mismatch')
    vocab=read(w/'characters.json')
    net=Corrector(len(vocab))
    net.load_state_dict(load_file(file))
    net.eval()
    tmp=w/'dynamic.onnx'
    torch.onnx.export(net,torch.ones((2,12),dtype=torch.long),tmp,input_names=['ids'],output_names=['logits'],
        dynamic_axes={'ids':{0:'batch',1:'length'},'logits':{0:'batch',1:'length'}},opset_version=18,dynamo=False)
    compact(tmp,output/'context.onnx',True)
    shutil.copyfile(w/'characters.json',output/'characters.json')
    probes=probe(net,output/'context.onnx',vocab)
    cfg['sizes']={k:(output/k).stat().st_size for k in [*cfg['sizes'],'context.onnx']}
    size=sum(cfg['sizes'].values())
    print(stage,size,cfg['sizes'],probes,flush=True)
    assert size+(output/'characters.json').stat().st_size<=cfg['bytes']
    cfg.update(version='1.5',adaptation=stage,editor14=cfg['checkpoint'],checkpoint=meta['sha256'],bytes=size,
               files={name:sha(output/name) for name in [*cfg['files'],'context.onnx','characters.json']},
               checks=probes)
    cfg.pop('exportError',None)
    write(output/'generator.json',cfg)
    for name in ('fifteenth.py','semantic15.py','document15.py','verify.py','NOTICE.txt','README.md'):
        source=Path(__file__).with_name(name)
        if source.is_file():shutil.copyfile(source,output/name)
if __name__=='__main__':export(*map(Path,sys.argv[1:4]),sys.argv[4])
