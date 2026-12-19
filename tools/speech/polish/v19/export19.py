"""Build and verify the same-size runnable 1.9 package. No model download at runtime."""
import argparse,hashlib,json,shutil,sys,zlib
from pathlib import Path

import numpy as np
from field19 import load,save,digest,fingerprint
from weights19 import MODULES,COUNTS,decode,HEADER,MAGIC,unpack
from weights19 import shapes,arrays,NAME,BUDGET,COUNT,CONFIGURATION,TAPS,Heads

BASE='74e791c62fb2015c7b7cfcd541f428cf9b3e6668abe471b90126b98d389d65bd'
HERE=Path(__file__).resolve().parent
CORE='alignment19 bridge19 ctc19 edges19 encoder19 language19 listen19 native19 refer19 spans19 support19 switchback19 weights19 revise19 resolve19 settle19 islands19 attribution19 relisten19 phase19 clauses19 seams19 lexical19 alerts19 agreement19 scope19 distance19 tempo19 cadence19 discourse19 reframe19 qualifier19 restate19 stitch19 presence19 rapid19 speaker19 crowd19 isolate19 absence19 auxiliary19 ordinal19 focus19 rejoin19 layered19 choices19 preference19 quorum19 residual19 spoken19 coalesce19 echoes19 junction19 sequences19 across19 spot19 cadential19 relations19 projection19 lattice19 linking19 repairframe19 wings19 repeatloss19 envelope19 adapter19 paragraph19 trailing19 named19 attachment19 onset19 precompute19 replay19 voicelist19 voicing19 jointvoice19 weakword19 compression19 continuity19 rhotic19 binding19 retime19 unfold19'
PUBLIC='polish19 audio19 local verify19'
LEGACY='audio18 polish18 revision18 final18 delivery18'


def parent_files(root):
    lock=root/'release.sha256'
    assert digest(lock)==BASE
    rows={}
    for line in lock.read_text('utf-8-sig').splitlines():
        sha,name=line.split('  ',1)
        f=(root/name).resolve(strict=True)
        assert f.is_relative_to(root.resolve()) and digest(f)==sha and name not in rows
        rows[name]=sha
    return rows


def copy(file,dest):
    if not dest.is_file() or digest(file)!=digest(dest):
        pending=dest.with_suffix('.pending')
        shutil.copyfile(file,pending)
        pending.replace(dest)
    assert digest(file)==digest(dest)


def share(parent,out,cfg):
    import onnx
    from onnx import external_data_helper as external
    base='morai-polish.onnx'
    anchor='morai-anchor.onnx'
    p=onnx.load(str(parent/base))
    a=onnx.load(str(parent/anchor))
    blob=(parent/anchor).read_bytes()
    w=next(t for t in p.graph.initializer if t.name=='words.weight.q8')
    v=next(t for t in a.graph.initializer if t.name==w.name)
    assert w.SerializeToString()==v.SerializeToString()
    n=len(v.raw_data)
    offset=blob.index(v.raw_data)
    assert offset==456776 and n==5022720
    external.set_external_data(w,location=anchor,offset=offset,length=n)
    w.ClearField('raw_data')
    packed=p.SerializeToString()
    assert cfg['sizes'][base]-len(packed)==COUNT*2
    (out/base).write_bytes(packed)
    # Expand the graph back from its external reference and compare the complete protobuf.
    expanded=onnx.load(str(out/base))
    name=next(t for t in expanded.graph.initializer if t.name==w.name)
    name.ClearField('data_location')
    assert hashlib.sha256(expanded.SerializeToString()).hexdigest()==cfg['files'][base]
    import onnxruntime as ort
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=3
    sessions=[ort.InferenceSession(str(f/base),opts,providers=['CPUExecutionProvider']) for f in (parent,out)]
    rng=np.random.default_rng(912145)
    checked=0
    for length in (4,8,12,29,60,79,94,96):
        for _ in range(4):
            case={'ids':rng.integers(3,501,size=(1,length),dtype=np.int64),'marks':np.zeros((1,length),np.int64)}
            u,z=[s.run(None,case) for s in sessions]
            assert len(u)==len(z) and all(np.array_equal(a,b) for a,b in zip(u,z))
            checked+=1
    return dict(shared=n,offset=offset,location=anchor,graph=base,original=cfg['files'][base],
                delta=COUNT*2,identicalProtobuf=True,identicalForwardRuns=checked)


def bank(paths):
    from safetensors.numpy import load_file
    parts=[]
    specs={}
    for name,folder in zip(CONFIGURATION,paths,strict=True):
        train=load(folder/'train.json')
        weights=folder/('reader.safetensors' if name=='acoustic' else 'head.safetensors')
        assert digest(weights)==train['weights']
        if name=='acoustic':
            assert train['config']==CONFIGURATION[name] and train['levels']==list(TAPS)
        else:
            assert train['kind']==name and train['config']==list(CONFIGURATION[name])
        params=load_file(str(weights))
        assert {k:tuple(p.shape) for k,p in params.items()}==shapes(name)
        raw=b''.join(params[k].astype('<f2').tobytes() for k in sorted(params))
        assert len(raw)==2*train['parameters']
        parts.append(raw)
        specs[name]=dict(size=len(raw),count=train['parameters'],hash=hashlib.sha256(raw).hexdigest(),
                         checkpoint=train['weights'],selected=train['selected'])
    blob=b''.join(parts)
    assert len(blob)==COUNT*2
    # Every byte participates in an actual inference tensor.
    for (name,group),chunk in zip(arrays(blob).items(),parts,strict=True):
        assert b''.join(group[k].astype('<f2').tobytes() for k in sorted(group))==chunk
    return blob,specs


def extensions(blob,specs,paths):
    from safetensors.numpy import load_file
    pieces=[]
    for kind,(path,file) in zip(MODULES,paths):
        train=load(path/'train.json')
        weights=path/(file+'.safetensors')
        cfg,form=MODULES[kind]
        assert train['kind']==kind and train['config']==cfg
        assert train['weights']==digest(weights)
        if kind=='concurrency':
            assert train['levels']==list(TAPS)
        params=load_file(str(weights))
        assert {k:a.shape for k,a in params.items()}==form()
        raw=b''.join(params[k].astype('<f2').tobytes() for k in sorted(params))
        assert len(raw)==COUNTS[kind]*2==train['parameters']*2
        specs[kind]=dict(size=len(raw),count=train['parameters'],hash=hashlib.sha256(raw).hexdigest(),
                         checkpoint=train['weights'],selected=train['selected'])
        pieces.append(raw)
    extra=b''.join(pieces)
    assert len(pieces)==len(paths)
    for item,raw in zip(unpack(extra).values(),pieces,strict=True):
        assert b''.join(item[k].astype('<f2').tobytes() for k in sorted(item))==raw
    combined=blob+extra
    high=combined[1::2]
    saving=len(extra)+HEADER.size
    # The split and DEFLATE level may vary with the exporter. Every
    # restored byte must match the corresponding training checkpoint.
    # High halves of fp16 weights are mostly uncorrelated. Filtering
    # short LZ matches can leave more room for frequency coding.
    options=([(5,s) for s in (zlib.Z_FILTERED,zlib.Z_HUFFMAN_ONLY,zlib.Z_RLE)]+
             [(j,zlib.Z_FILTERED) for j in (4,6,7,8,9)] if 'junction' in specs else
             [(j,zlib.Z_DEFAULT_STRATEGY) for j in (4,6,5,7,9)])
    for level,strategy in options:
        low,limit=saving,len(high)
        while low<=limit:
            n=(low+limit)//2
            codec=zlib.compressobj(level,zlib.DEFLATED,15,9 if strategy else 8,strategy)
            packed=codec.compress(high[:n])+codec.flush()
            diff=n-len(packed)
            if diff==saving:
                head=HEADER.pack(MAGIC,n,len(packed),len(extra)//2,zlib.crc32(combined))
                out=head+packed+high[n:]+combined[::2]
                assert len(out)==len(blob) and decode(out)==(blob,extra)
                return out,dict(prefix=n,zlibBytes=len(packed),level=level,strategy=strategy,indexBytes=len(head),
                         encodedBytes=len(out),restoredBytes=len(combined),roundTrip=True,
                         previous=hashlib.sha256(blob).hexdigest(),raw=hashlib.sha256(combined).hexdigest())
            if diff<saving:
                low=n+1
            else:
                limit=n-1
    raise RuntimeError('Lossless target not representable with this set of coefficients')


def wordbank(folder,model,specs):
    """Recompress one existing stream without changing any graph bytes."""
    from safetensors.numpy import load_file
    import voicelist19 as words
    from voicing19 import network
    train=load(folder/'train.json')
    frozen=folder/'voicing.safetensors'
    assert train['complete'] and train['weights']==digest(frozen)
    assert train['selected']==max(train['history'],key=lambda r:r['ap'])['epoch']
    assert train['parameters']==words.COUNT
    for name,h in train['code'].items():
        assert h==digest(HERE/(name+'.py'))
    values=load_file(str(frozen))
    assert all(v.dtype==np.dtype('<f2')for v in values.values())
    raw=b''.join(values[k].tobytes() for k in sorted(values))
    check=network(raw,'cpu')
    assert set(check.state_dict())==set(values) and len(raw)==2*words.COUNT
    for k,tensor in check.state_dict().items():
        assert np.array_equal(values[k],tensor.numpy())
    path=model/'context.onnx.z'
    original=path.read_bytes()
    graph=zlib.decompress(original)
    packed=zlib.compress(graph,4)
    assert zlib.decompress(packed)==graph and len(packed)+len(raw)==len(original)
    path.write_bytes(packed)
    (model/words.NAME).write_bytes(raw)
    specs['voicing']=dict(size=len(raw),count=words.COUNT,hash=hashlib.sha256(raw).hexdigest(),
                          checkpoint=train['weights'],selected=train['selected'])
    return dict(name=path.name,graph=hashlib.sha256(graph).hexdigest(),level=4,
                original=len(original),packed=len(packed),delta=len(raw),identical=True)


def runtime(out,partial=False):
    model=out/'model'
    for dest,items in [(model,CORE),(out,PUBLIC)]:
        for name in items.split():
            file=HERE/(name+'.py')
            if file.is_file() or not partial:
                copy(file,dest/file.name)


def build(work,parent,out,versions,partial=False,concurrency=None,separate=None,absence=None,choice=None,junction=None,spoken=None,voicing=None):
    for path in (parent,work):
        assert not out.resolve()==path.resolve()
    assert not out.resolve().is_relative_to(parent.resolve())
    files=parent_files(parent)
    old=parent/'model'
    src=load(old/'generator.json')
    assert src['bytes']==sum(src['sizes'].values())==BUDGET
    model=out/'model'
    model.mkdir(parents=True,exist_ok=True)
    for key in sorted(files):
        if not key.startswith('model/'):
            continue
        file=parent/key
        if file.name in ('generator.json','morai-polish.onnx','verify.py','README.md','REPRODUCE.md'):
            continue
        copy(file,model/file.name)
    for name in LEGACY.split():
        file=parent/(name+'.py')
        assert file.name in files
        copy(file,model/file.name)
    # Pin the inherited loader to this edition in the new folder only.
    text=(old/'text17.py').read_text('utf8')
    assert text.count('1.8')==3
    (model/'text17.py').write_text(text.replace('1.8','1.9'),'utf8')
    tests=(old/'verify.py').read_text('utf8')
    tests=tests.replace("sys.path.insert(0,str(MODEL))","sys.path[:0]=[str(MODEL.parent),str(MODEL)]")
    tests=tests.replace("from polish18 import Editor","from polish19 import Editor")
    tests=tests.replace("self.assertEqual(config['version'],'1.8')","self.assertEqual(config['version'],'1.9')")
    (model/'verify.py').write_text(tests,'utf8')
    sharing=share(old,model,src)
    blob,heads=bank([work/k for k in versions])
    encoding=None
    if spoken and not junction:
        raise ValueError('Missing junction weights')
    if junction and not choice:
        raise ValueError('Missing ranking weights')
    if choice and not absence:
        raise ValueError('Missing temporal detector')
    if absence and not separate:
        raise ValueError('Missing separation weights')
    if separate and not concurrency:
        raise ValueError('Missing concurrency weights')
    if concurrency:
        paths=[(work/concurrency,'speaker')]
        if separate:
            paths.append((work/separate,'filter'))
        if absence:
            paths.append((work/absence,'absence'))
        if choice:
            paths.append((work/choice,'choice'))
        if junction:
            paths.append((work/junction,'junction'))
        if spoken:
            initial=load(work/spoken/'train.json')['sources'][0]
            if initial!=heads['revision']['checkpoint']:
                raise ValueError('Conversational update requires its original text head')
            paths.append((work/spoken,'update'))
        blob,encoding=extensions(blob,heads,paths)
    (model/NAME).write_bytes(blob)
    names=[NAME]
    layout='-'.join(heads)
    if voicing:
        if not spoken:
            raise ValueError('Missing spoken weights')
        from voicelist19 import NAME as VOICING
        sharing['context']=wordbank(work/voicing,model,heads)
        names.append(VOICING)
    sizes={k:(model/k).stat().st_size for k in [*src['sizes'],*names]}
    verified={k:digest(model/k) for k in [*src['files'],*names]}
    checkpoint=fingerprint(verified)
    cfg=dict(src,version='1.9',variant='1.9',stage='evidence',adaptation='acoustic-context-revision',
             parent=src['checkpoint'],checkpoint=checkpoint,sizes=sizes,files=verified)
    if concurrency:
        cfg.update(stage='concurrent',adaptation=layout)
    if voicing:
        from jointvoice19 import MODES
        levels=load(work/voicing/'train.json')['levels']
        mode,=[key for key,v in MODES.items()if list(v)==levels]
        cfg.update(voicing=mode)
    if junction:
        folder=work/junction
        spec=load(folder/'train.json')
        mode=spec.get('localization')
        registry=folder/'registry.json'
        if registry.is_file():
            assert digest(registry)==spec['registry']
            sources=load(registry)['trace']
            actual='envelope' if 'envelope' in sources else 'posterior' if 'conference19' in sources else 'path'
            if mode is not None and mode!=actual:
                raise ValueError('Wrong feature representation')
            mode=actual
        if mode not in ('posterior','path','envelope'):
            raise ValueError('Unknown boundary representation')
        if mode in ('posterior','envelope'):
            cfg.update(localization=mode)
    assert sum(sizes.values())==BUDGET
    (model/'generator.json').write_text(json.dumps(cfg,separators=(',',':'),ensure_ascii=False),'utf8')
    before=(old/'generator.json').stat().st_size
    after=(model/'generator.json').stat().st_size
    assert after<=before
    runtime(out,partial)
    Heads(model,load(model/'generator.json'))
    meta=dict(parent=BASE,checkpoint=checkpoint,bytes=sum(sizes.values()),sizes=sizes,files=verified,
              sharing=sharing,tensors=heads,encoding=encoding,metadata=[before,after])
    save(out/'budget19.json',meta)
    print(checkpoint,BUDGET,'fp16',sum(v['count']for v in heads.values()),'JSON',before,after,flush=True)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions must be enabled')
    cli=argparse.ArgumentParser()
    for name in ('work','parent','output'):
        cli.add_argument(name,type=Path)
    cli.add_argument('revision')
    cli.add_argument('--reference',default='match1')
    cli.add_argument('--audio',default='dual3')
    cli.add_argument('--concurrency')
    cli.add_argument('--separate')
    cli.add_argument('--absence')
    cli.add_argument('--choice')
    cli.add_argument('--junction')
    cli.add_argument('--spoken')
    cli.add_argument('--voicing')
    cli.add_argument('--prototype',action='store_true')
    args=cli.parse_args()
    build(args.work,args.parent,args.output,[args.audio,args.reference,args.revision],args.prototype,args.concurrency,args.separate,args.absence,args.choice,args.junction,args.spoken,args.voicing)
