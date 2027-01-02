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
    test=load('session14/manifest.json')
    test_hashes={r['sha256'] for r in test}
    test_speakers={r['speaker'] for r in test}
    assert len(test_hashes)==len(test)==64
    assert not test_hashes.intersection(r['sha256'] for r in load('talk/manifest.json'))

    assert not test_hashes.intersection(r['sha256'] for r in load('focus11/asr.json'))
    assert not test_hashes.intersection(r['sha256'] for r in load('session12/asr.json'))
    assert not test_hashes.intersection(r['sha256'] for r in load('session13/asr.json'))
    assert HELD<=test_speakers
    for r in test:
        assert digest((work/'session14'/(r['code']+'.pcm')).read_bytes())==r['sha256']
    stages={}
    for stage in ('phonetic',):
        meta=train['natural']
        pool={code:r for code,r,_,row,_ in speech(work,stage!='language') if row}
        assert len(pool)==meta['unique']
        assert digest(json.dumps(sorted(pool)).encode())==meta['sources']
        assert sorted({r['speaker'] for r in pool.values()})==meta['speakers']
        assert not test_speakers.intersection(meta['speakers'])
        stages[stage]=set(pool)
    # Additional text training prompts read the training-speaker side of this
    # pool. Count the entire set as exposed even if no prompt was sampled.
    for i in range(3):
        for code,r in load(f'live{i}/pool.json').items():
            if r['speaker'] not in HELD:pool[code]=r
    assert not {v['speaker'] for v in pool.values()} & test_speakers
    selected=set(pool)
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
                trainingSpeakers=len({v['speaker'] for v in pool.values()}),
                candidateClips=predecoded,excludedTestClips=excluded,testingClips=len(test_hashes),
                testingSpeakers=sorted(test_speakers),sharedSpeakers=0,sharedAudio=0,
                trainHash=digest(json.dumps(sorted(waveforms)).encode()),
                evalHash=digest(json.dumps(sorted(test_hashes)).encode()))
    used=set(load(train['selectedStage']+'-clips.json'))
    assert digest(json.dumps(sorted(used)).encode())==train['natural']['audioSet']
    read_train={r['sha256'] for r in load('read-train/manifest.json')}
    read_test={r['sha256'] for r in load('read-test/manifest.json')}
    assert len(read_train)==320 and len(read_test)==64
    assert not (read_train|waveforms|used)&(read_test|test_hashes)
    assert used<=read_train|waveforms
    assert all(r['sha256']==digest((work/'read-test'/(r['code']+'.pcm')).read_bytes()) for r in load('read-test/manifest.json'))
    result.update(readTraining=len(read_train),readTesting=len(read_test),usedASR=len(used),
                  readTestSeconds=round(sum(r['seconds'] for r in load('read-test/manifest.json')),3),
                  conversationSeconds=round(sum((work/'session14'/(r['code']+'.pcm')).stat().st_size for r in test)/32000,3),
                  readTestHash=digest(json.dumps(sorted(read_test)).encode()))
    print(result)
    (root/'separation.json').write_text(json.dumps(result,indent=2),'utf8')


if __name__=='__main__':
    verify(Path(sys.argv[1]),Path(sys.argv[2]))
