"""Rebuild the selected IDs. Hash all selected waveforms, including transcript-only rows."""
import hashlib
import io
import json
from pathlib import Path
import sys

import numpy as np
import pyarrow.parquet as pq
import soundfile as sf
from conversations import BLOCKS
from fieldtalk import HELD
from practice11 import conversations as speech


def digest(data):
    return hashlib.sha256(data).hexdigest()


def verify(work,root):
    def load(name):
        return json.loads((work/name).read_text('utf8'))
    train=json.loads((root/'training.json').read_text('utf8'))
    test=load('session12/manifest.json')
    test_hashes={r['sha256'] for r in test}
    test_speakers={r['speaker'] for r in test}
    assert len(test_hashes)==len(test)==64
    assert not test_hashes.intersection(r['sha256'] for r in load('talk/manifest.json'))
    assert not test_hashes.intersection(r['sha256'] for r in load('fieldtalk/manifest.json'))
    assert not test_hashes.intersection(r['sha256'] for r in load('focus11/asr.json'))
    assert not test_hashes.intersection(r['sha256'] for r in load('session11/asr.json'))
    assert HELD<=test_speakers
    for r in test:
        assert digest((work/'session12'/(r['code']+'.pcm')).read_bytes())==r['sha256']
    stages={}
    for stage in ('language','audio','context','focus','lexical'):
        meta=train[stage]['natural']
        pool={code:r for code,r,_,row,_ in speech(work,stage!='language') if row}
        assert len(pool)==meta['unique']
        assert digest(json.dumps(sorted(pool)).encode())==meta['sources']
        assert sorted({r['speaker'] for r in pool.values()})==meta['speakers']
        assert not test_speakers.intersection(meta['speakers'])
        stages[stage]=set(pool)
    assert stages['language']<=stages['audio']==stages['context']==stages['focus']==stages['lexical']
    selected=stages['audio']
    waveforms=set()
    predecoded=excluded=0
    for i,(_,sha) in enumerate(BLOCKS):
        for r in load(f'live{i}/manifest.json'):
            predecoded+=1
            if r['sha256'] in test_hashes:
                assert r['speaker'] in HELD and r['code'] not in selected
                excluded+=1
        file=work/f'conversation-{i}.parquet'
        assert digest(file.read_bytes())==sha
        data=pq.read_table(file,columns=['audio','original_speaker_id'])
        for code in sorted(selected):
            part,index=map(int,code.split('-'))
            if part!=i:
                continue
            r=data.slice(index,1).to_pylist()[0]
            assert r['original_speaker_id']==pool[code]['speaker']
            audio,sr=sf.read(io.BytesIO(r['audio']['bytes']),dtype='float32')
            assert sr==16000 and audio.ndim==1
            raw=np.rint(audio*32768).clip(-32768,32767).astype('<i2').tobytes()
            h=digest(raw)
            assert h not in test_hashes and h==pool[code].get('sha256',h)
            waveforms.add(h)
        del data
    result=dict(trainingClips=len(selected),distinctTrainingAudio=len(waveforms),
                trainingSpeakers=len(train['audio']['natural']['speakers']),
                candidateClips=predecoded,excludedTestClips=excluded,testingClips=len(test_hashes),
                testingSpeakers=sorted(test_speakers),sharedSpeakers=0,sharedAudio=0,
                trainHash=digest(json.dumps(sorted(waveforms)).encode()),
                evalHash=digest(json.dumps(sorted(test_hashes)).encode()))
    print(result)
    (root/'separation.json').write_text(json.dumps(result,indent=2),'utf8')


if __name__=='__main__':
    verify(Path(sys.argv[1]),Path(sys.argv[2]))
