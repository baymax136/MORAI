"""Separate held-out live audio by source speaker, normalized texts and PCM digests."""
import sys,hashlib,json
from pathlib import Path
from collections import Counter
from controls14 import fingerprint,read

def check(w,root):
    channels={}
    data={}
    for source in ['actual15','session15','read15','read-test','session14']:
        folder=w/source
        records=read(folder/'manifest.json')
        actors=set()
        audio=set()
        time=0
        for r in records:
            pcm=(folder/(r['code']+'.pcm')).read_bytes()
            h=hashlib.sha256(pcm).hexdigest()
            assert h==r['sha256'] and h not in audio
            audio.add(h)
            if 'speaker' in r:actors.add(r['speaker'])
            time+=len(pcm)
        channels[source]=(actors,audio)
        data[source]=dict(speakers=len(actors),files=len(audio),seconds=time/32000,audio=fingerprint(sorted(audio)))
        if source in ['session15','read15']:
            reviews=read(folder/'warm.json')
            panel=[p['alternatives'] for p in reviews['results'] if p['alternatives']['attempted']]
            data[source]['selective']=dict(loadMs=reviews['loadMs'],attempted=len(panel),
                complete=sum(bool(r['acoustic']) for r in panel),timedOut=sum(r['timedOut'] for r in panel))
    for k,(actors,waves) in channels.items():
        for j,(other,pcm) in channels.items():
            if k==j:continue
            assert not waves&pcm
            if k=='actual15':assert not actors&other
    splits={'train':set(),'dev':set()}
    for part in ['real','open']:
        for k,rows in read(w/(part+'-hashes.json')).items():splits[k].update(rows)
    assert not splits['train']&splits['dev']
    overlap={k:read(root/(k+'.json'))['overlap'] for k in ['text','prior','spoken','natural','upstream','read','large']}
    report=dict(data=data,duplicateClips=0,trainAndDevelopmentOverlap=0,ascendTrainTestSpeakerOverlap=0,
                unique={k:len(v) for k,v in splits.items()},overlap=overlap)
    print(json.dumps(data),flush=True)
    (root/'separation.json').write_text(json.dumps(report,indent=2),'utf8')
if __name__=='__main__':check(*map(Path,sys.argv[1:]))
