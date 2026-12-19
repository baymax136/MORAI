"""Blind acoustic development runner; no per-clip outputs outside the working directory."""
from pathlib import Path
import argparse,hashlib
import numpy as np
from phonetic13 import Index
from field19 import load,save,fingerprint,digest,data,raw
from record19 import load_run
from frames19 import read_frames
from native19 import Recognizer
from audio18 import checked,LIBRARY,WEIGHTS
from alignment19 import Track,Alphabet
from listen19 import candidates,focused


def posteriors(work,folder,name):
    out=work/'posteriors'
    out.mkdir(exist_ok=True)
    meta=load(folder/'train.json')
    weights=folder/'reader.safetensors'
    assert digest(weights)==meta['weights']
    layers=load(work/'layers'/(name+'.json'))
    assert layers['levels']==meta['levels']
    version=meta['weights'][:12]
    path=out/(name+'-'+version+'.fp16')
    info=path.with_suffix('.json')
    codes=411+int(meta['config'].get('switch',False))
    sizes=np.cumsum([0]+layers['lengths'])
    spec=dict(weights=meta['weights'],acoustic=layers['hash'],source=layers['source'],
              outputs=codes,shape=[int(sizes[-1]),codes])
    if not path.exists() or not info.exists():
        import torch
        from ctc19 import Reader
        from safetensors.torch import load_file
        torch.set_num_threads(4)
        model=Reader(**meta['config'])
        model.load_state_dict(load_file(weights))
        model.eval()
        _,records=read_frames(work,name)
        with torch.inference_mode(),path.open('wb') as stream:
            for i in range(0,len(records),48):
                batch=[torch.tensor(x) for _,x in records[i:i+48]]
                a=torch.nn.utils.rnn.pad_sequence(batch,batch_first=True)
                logp=model(a).log_softmax(-1).half().numpy()
                for x,p in zip(batch,logp):
                    stream.write(p[:len(x)].tobytes())
        save(info,dict(spec,sha256=digest(path)))
    assert load(info)==dict(spec,sha256=digest(path))
    m=np.memmap(path,mode='r',dtype='<f2',shape=tuple(spec['shape']))
    return [m[i:j] for i,j in zip(sizes[:-1],sizes[1:])]


def drafts(work,name,partial=False):
    if name=='archive':
        return [z['input'] for z in data(work,name)]
    return [z['heard'][0] for z in load_run(work,name,'whole',partial)['rows']]


class Replay:
    def __init__(self,work,recognizer=None):
        self.key=LIBRARY+WEIGHTS
        self.recognizer=recognizer
        self.root=work/'replay'
        self.root.mkdir(exist_ok=True)
        self.reads=self.calls=0

    def decode(self,x):
        blob=checked(x)
        sha=hashlib.sha256(self.key.encode()+blob).hexdigest()
        path=self.root/(sha+'.json')
        self.reads+=1
        if not path.exists():
            if self.recognizer is None:
                raise KeyError('Uncached ASR view')
            self.calls+=1
            text=self.recognizer.decode(blob)
            save(path,dict(key=sha,text=text))
        obj=load(path)
        assert obj['key']==sha and type(obj['text'])==str
        return obj['text']


def main(args):
    w=args.work
    alphabet=Alphabet(Index(args.parent/'model/readings.gz'))
    with Recognizer(args.bin,args.models) as asr:
        assert 'Vulkan' in asr.backend
        replay=Replay(w,asr)
        for name in args.panels:
            pred=posteriors(w,w/args.reader,name)
            played=[]
            pending=[]
            for i,(row,x,p) in enumerate(zip(data(w,name),drafts(w,name,args.partial),pred)):
                track=Track(alphabet,p)
                items=candidates(track,x)
                if not items:
                    continue
                pending.append((i,row,x,items,track))
            pending.sort(key=lambda a:-a[3][0].score)
            print(name,len(pending),flush=True)
            for i,row,x,items,track in pending:
                views=[]
                for tag,wave in focused(track,raw(w,row),items):
                    heard=replay.decode(wave)
                    views.append((tag,heard))
                played.append(dict(i=i,x=x,views=views))
                if len(played)%8==0 or len(played)==len(pending):
                    save(w/(args.reader+'-'+name+'-crop.json'),played)
                    print(name,len(played),replay.reads,replay.calls,flush=True)


if __name__=='__main__':
    assert __debug__
    parser=argparse.ArgumentParser()
    for k in ('work','parent','bin','models'):
        parser.add_argument(k,type=Path)
    parser.add_argument('reader')
    parser.add_argument('panels',nargs='+')
    parser.add_argument('--partial',action='store_true')
    main(parser.parse_args())
