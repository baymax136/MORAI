"""Collect local ASR and SayIt baselines without giving a reference to either model."""
from hashlib import sha256
from pathlib import Path
import json,sys
from argparse import Namespace
from compare import transcribe,sayit
import numpy as np
def read(p):return json.loads(p.read_text('utf8'))
def fingerprint(data):return sha256(json.dumps(data,ensure_ascii=False,sort_keys=True).encode()).hexdigest()
def control(work,binpath,say,kind):
    args=Namespace(bin=binpath,sayit=say,repeat=1,score_empty=True)
    data={};backend=None
    if kind=='text':
        dataset=read(Path(__file__).with_name('challenge15.json'))
        data['text']=[x['input'] for x in dataset]
    else:
        folder=work/kind
        meta=read(folder/'manifest.json')
        source=read(folder/'asr.json')
        data['small']=[]
        waves=[]
        ranges={}
        offset=0
        for i,(r,rec) in enumerate(zip(meta,source,strict=True)):
            assert r['code']==rec['code']
            raw=(folder/(r['code']+'.pcm')).read_bytes()
            assert sha256(raw).hexdigest()==r['sha256']==rec['sha256']
            data['small'].append(rec['segments'][0]['text'])
            samples=np.frombuffer(raw,dtype='<i2').astype(np.float32)/32768.
            waves.append(samples)
            ranges[str(i)]=[[offset,offset+len(samples)]]
            offset+=len(samples)
        backend,recognized=transcribe(np.concatenate(waves),ranges,args)
        data['large']=[recognized[str(i)] for i in range(len(waves))]
    inputs={name+str(i):q for name,items in data.items() for i,q in enumerate(items) if q.strip()}
    ctrl,worker=sayit(args,'4B',inputs,target_lang='中文')
    assert worker['gpu'] and set(ctrl)==set(inputs)
    artifact=dict(drafts=data,control=ctrl,worker=worker,backend=backend,fingerprint=fingerprint(data))
    (work/(kind+'-ctrl.json')).write_text(json.dumps(artifact,ensure_ascii=False),'utf8')
    print(kind,len(inputs),worker,backend,flush=True)
if __name__=='__main__':control(*map(Path,sys.argv[1:4]),sys.argv[4])

