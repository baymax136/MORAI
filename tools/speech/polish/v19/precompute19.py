"""Hoist constant dequantization into memory for two pinned CPU graphs.

The distributable contains the original compact graphs only. Keep the
original execution path when the optional protobuf runtime is absent or
the installed execution provider changes *any* probe logit. No sentence,
audio sample or tensor from a user request is used for initialization.
"""
from pathlib import Path
import hashlib,os
import numpy as np

ANCHOR='morai-anchor.onnx'
POLISH='morai-polish.onnx'
HASH={ANCHOR:'d73328fcc1231e2e874fe39e6110a27110ab2c3047dd6252eadb840c764cc7e2',
      POLISH:'3455627d717bfee43a29a53195b6a2ed513e47b72ddc77506c5439f2d2fddd7d'}


def schema():
    """A read/write view of the ONNX fields we touch. All other fields
    are preserved verbatim by protobuf, including the graph's I/O and opset.
    No external file is read based on a name supplied by a protobuf.
    """
    from google.protobuf import descriptor_pb2 as pb,descriptor_pool,message_factory
    descriptor=pb.FileDescriptorProto(name='view.proto',package='morai',syntax='proto2')
    def message(name,fields):
        msg=descriptor.message_type.add(name=name)
        for number,key,kind,many in fields:
            f=msg.field.add(number=number,name=key,label=3 if many else 1)
            if isinstance(kind,str):
                f.type=11
                f.type_name='.morai.'+kind
            else:
                f.type=kind
    # Standard protobuf scalar IDs: int64 3, int32 5, string 9, bytes 12.
    message('Pair',[(1,'key',9,0),(2,'value',9,0)])
    message('Tensor',[(1,'dims',3,1),(2,'data_type',5,0),(8,'name',9,0),(9,'raw',12,0),
                      (13,'external','Pair',1),(14,'location',5,0)])
    message('Attribute',[(1,'name',9,0),(3,'i',3,0)])
    message('Node',[(1,'inputs',9,1),(2,'outputs',9,1),(4,'op',9,0),(5,'attributes','Attribute',1)])
    message('Graph',[(1,'nodes','Node',1),(5,'tensors','Tensor',1)])
    message('Model',[(7,'graph','Graph',0)])
    pool=descriptor_pool.DescriptorPool()
    pool.Add(descriptor)
    return message_factory.GetMessageClass(pool.FindMessageTypeByName('morai.Model'))


def expand(cls,source,anchor):
    graph=cls.FromString(source)
    g=graph.graph
    index={t.name:t for t in g.tensors}
    keep=[]
    exclude=set()
    expanded=[]
    for node in g.nodes:
        if node.op!='DequantizeLinear':
            keep.append(node)
            continue
        weights,scales,zero=(index[k] for k in node.inputs)
        attrs={a.name:a.i for a in node.attributes}
        if (attrs.get('axis') not in (0,1) or len(node.outputs)!=1 or len(weights.dims)!=2
                or (weights.data_type,scales.data_type,zero.data_type)!=(3,1,3)
                or scales.dims!=zero.dims or list(scales.dims)!=[weights.dims[attrs['axis']]]
                or len(zero.raw)!=zero.dims[0] or any(zero.raw)):
            raise ValueError('Unexpected quantization layout')
        if weights.location:
            external={k.key:k.value for k in weights.external}
            if (weights.name!='words.weight.q8' or external!={'location':ANCHOR,'offset':'456776','length':'5022720'}):
                raise ValueError('Unexpected shared embedding')
            raw=memoryview(anchor)[456776:456776+5022720]
        else:
            raw=weights.raw
        data=np.frombuffer(raw,np.int8).reshape(tuple(weights.dims))
        scale=np.frombuffer(scales.raw,'<f4').reshape((-1,1) if attrs['axis']==0 else (1,-1))
        # Zero point is identically zero for all 70 dequantizers.
        value=np.multiply(data,scale,dtype=np.float32)
        expanded.append((node.outputs[0],value))
        exclude.update(node.inputs)
    if len(expanded)!=35 or len(exclude)!=105:
        raise ValueError('Missing dequantization nodes')
    del g.nodes[:]
    g.nodes.extend(keep)
    for j in reversed(range(len(g.tensors))):
        if g.tensors[j].name in exclude:
            del g.tensors[j]
    for name,value in expanded:
        g.tensors.add(name=name,dims=value.shape,data_type=1,raw=value.astype('<f4',copy=False).tobytes())
    return graph.SerializeToString()


def compare(original,optimized):
    rng=np.random.default_rng(171904)
    for batch,n in ((1,9),(1,34),(2,61)):
        ids=rng.integers(1,501,size=(batch,n),dtype=np.int64)
        feeds={'ids':ids,'marks':rng.integers(0,4,size=ids.shape,dtype=np.int64)}
        old=original.run(None,feeds)
        new=optimized.run(None,feeds)
        if len(old)!=len(new) or not all(np.array_equal(x,y)for x,y in zip(old,new)):
            return False
    return True


def prepare(editor):
    if os.environ.get('MORAI_POLISH_PRECOMPUTE')=='0':
        return 'disabled'
    if editor.fast.anchor is None:
        return 'unavailable'
    try:
        cls=schema()
    except (ImportError,AttributeError):
        return 'unavailable'
    import onnxruntime as ort
    folder=Path(editor.folder)
    blobs={name:(folder/name).read_bytes() for name in HASH}
    if any(hashlib.sha256(blobs[k]).hexdigest()!=v for k,v in HASH.items()):
        return 'unsupported'
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=editor.threads
    opts.add_session_config_entry('session.intra_op.allow_spinning','0')
    # A packed MatMul kernel can change the reduction order. Retain the
    # original accumulation path for these two graphs.
    opts.add_session_config_entry('session.disable_prepacking','1')
    active=[]
    for name,session in ((POLISH,editor.fast.session),(ANCHOR,editor.fast.anchor)):
        model=expand(cls,blobs[name],blobs[ANCHOR])
        new=ort.InferenceSession(model,sess_options=opts,providers=['CPUExecutionProvider'])
        del model
        if not compare(session,new):
            return 'different'
        active.append(new)
    editor.fast.session,editor.fast.anchor=active
    return 'verified'


def setup(editor):
    # The editor already owns two usable, validated sessions. Activation
    # is atomic. An incompatible optional runtime must not block dictation.
    try:
        return prepare(editor)
    except (MemoryError,ImportError,AttributeError,RuntimeError,OSError,ValueError,TypeError,KeyError):
        return 'unavailable'
    except Exception as error:
        if type(error).__module__.startswith(('onnxruntime.','google.protobuf.')):
            return 'unavailable'
        raise
