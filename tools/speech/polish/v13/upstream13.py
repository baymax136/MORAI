"""External ASR sensitivity test. Same public recordings, same edit checkpoints."""
from pathlib import Path
from argparse import Namespace
from collections import Counter
from hashlib import sha256
import sys,json,time

import numpy as np
from bench13 import rows, read, letters, metrics
from compare import transcribe, sayit, ASR
from thirteenth import Editor
from twelfth import Editor as Old


def check(work,old,root,binpath,saypath):
    items=rows(work,'natural')
    assert len(items)==64
    out=read(root/'natural.json')
    history=read(root/'training.json')
    assert out['model']==history['sha256']
    samples=[]
    ranges={}
    start=0
    for i,item in enumerate(items):
        raw=np.frombuffer(item['path'].read_bytes(),'<i2').astype(np.float32)/32768.
        samples.append(raw)
        ranges[str(i)]=[[start,start+len(raw)]]
        start+=len(raw)
    assert round(start/16000,3)==out['seconds']
    conf=Namespace(bin=binpath,sayit=saypath,repeat=1,score_empty=True)
    t0=time.perf_counter()
    backend,asr=transcribe(np.concatenate(samples), ranges,conf)
    delay=time.perf_counter()-t0
    spec=read(root/'separation.json')
    assert spec['evalHash']==sha256(json.dumps(sorted(r['audio'] for r in items)).encode()).hexdigest()
    print(backend,len(asr),round(delay,2),flush=True)
    controls={}
    workers={}
    drafts={k:s for k,s in asr.items() if s.strip()}
    for label,lang in [('4B','中文')]:
        controls[label],workers[label]=sayit(conf,'4B',drafts,target_lang=lang)
        assert workers[label]['gpu'] and set(controls[label])==set(drafts)
    new=Editor(root/'model')
    editors={'1.2':Old(old/'model'),'base':new,'1.3':new}
    stats=Counter()
    seen={h for stage in ('phonetic','context') for z in
          read(work/(stage+'-hashes.json')).values() for h in z}
    overlap=0
    for i,item in enumerate(items):
        x=item['input']=asr[str(i)]
        overlap+=int(sha256(letters(x).encode()).hexdigest() in seen)
        seg=[dict(item['segments'][0],text=x)]
        result=item['output']={'asr':x}
        for label,model in editors.items():
            result[label],s=model.analyze(x,segments=seg,pcm=item['path'].read_bytes(),reviews=item['reviews'] if label=='1.3' else None)
            assert not s.get('fallback') and not s.get('badTiming')
            if label=='1.3':
                stats.update(s)
        stats['changedAfterReview']+=int(result['1.3']!=result['base'])
        for label,c in controls.items():
            result[label]=c.get(str(i),{}).get('text','')
    summary={}
    for tag in out['summary']:
        data=[r for r in items if tag=='all' or r['group']==tag]
        summary[tag]={k:metrics(data,k,letters) for k in items[0]['output']}
    meta=dict(backend=backend,model=out['model'],asr=ASR[0],asrHash=ASR[1],
              worker=workers,audio=spec['evalHash'],seconds=out['seconds'],secondsASR=round(delay,3),
              overlap=overlap,summary=summary,trace=stats,
              inputs=sha256(json.dumps(drafts,ensure_ascii=False).encode()).hexdigest())
    (root/'upstream.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),'utf8')
    print({k:(v['exact'],v['cer'],v['damage']) for k,v in summary['all'].items()},flush=True)


if __name__=='__main__':
    check(*map(Path,sys.argv[1:]))
