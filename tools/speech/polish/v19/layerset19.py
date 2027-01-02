"""Time-only supervision for the amount of simultaneous speech.

Use previously pinned AISHELL-4 training days. A speaker count, not
reference words or recognition mistakes, is the new target. Single-person
controls keep their original partition. The other channel is never read.
"""
from collections import Counter
import hashlib,sys
from pathlib import Path

import soundfile as sf
from practice19 import VALID_DAYS
from field19 import data,h,load,save,digest,fingerprint,letters
from far19 import grid
from concurrent19 import ranges,SPLIT
from download import verify

PANEL='parallel19'


def create(work):
    from integrity19 import CALIBRATE,CONFIRM,TRAIN
    constants=load(Path(__file__).with_name('practice19.json'))
    mapping={Path(s['path']).name:s for s in constants['files']}
    assert len(mapping)==len(constants['files']) and all(s['path'].startswith('train_') for s in mapping.values())
    forbidden=set()
    hashes=set()
    for root,tags in [(work,TRAIN+CALIBRATE+CONFIRM+['restart19',*SPLIT.values()]),
                      (work/'extension',['conference19','aishelltrain'])]:
        for name in tags:
            for row in data(root,name):
                hashes.add(row['sha256'])
                forbidden.add(h(row['expected']))
    root=work/'practice19'
    dest=work/PANEL
    dest.mkdir(exist_ok=True)
    stats=Counter()
    rows=[]
    for key in sorted(mapping):
        if not key.endswith('.TextGrid'):
            continue
        sheet=root/key
        source=sheet.with_suffix('.flac')
        assert verify(sheet,mapping[key]) and verify(source,mapping[source.name])
        date=sheet.stem.split('_')[0]
        split='validation' if date in VALID_DAYS else 'train'
        grouped=list(ranges(grid(sheet)))
        with sf.SoundFile(source) as flac:
            assert flac.samplerate==16000 and flac.channels==8
            for j,grp in enumerate(grouped):
                if len({p for a,b,p,_ in grp})<2:
                    continue
                lo=grp[0][0]
                hi=max(z[1]for z in grp)
                prev=max(b for a,b,_,_ in grouped[j-1]) if j else 0
                nxt=grouped[j+1][0][0] if j+1<len(grouped) else len(flac)
                start=max(0,lo-min((lo-prev)//2,2880))
                stop=min(len(flac),hi+min((nxt-hi)//2,3200))
                if not 16000<=stop-start<=18*16000 or start>lo or stop<hi:
                    continue
                text=''.join(v for a,b,p,v in grp)
                if not letters(text) or h(text) in forbidden:
                    continue
                flac.seek(start)
                pcm=flac.read(stop-start,dtype='int16')[:,0].astype('<i2').tobytes()
                sha=hashlib.sha256(pcm).hexdigest()
                assert len(pcm)==(stop-start)*2 and sha not in hashes
                code=sheet.stem+f'@{start}-{stop}'
                path=dest/(code+'.pcm')
                if path.is_file():
                    assert digest(path)==sha
                else:
                    path.write_bytes(pcm)
                intervals=[[a-start,b-start,p,len(letters(v))]for a,b,p,v in grp]
                rows.append(dict(code=code,sha256=sha,audio=PANEL+'/'+path.name,
                          day=date,split=split,expected=text,seconds=len(pcm)/32000.,
                          spans=intervals,source='AISHELL-4 train channel 0'))
                stats[split]+=1
                stats[split+'Samples']+=stop-start
                hashes.add(sha)
                forbidden.add(h(text))
        print(sheet.stem,len(rows),flush=True)
    assert set(z['day'] for z in rows if z['split']=='validation')==VALID_DAYS
    assert stats['train']>5500 and stats['validation']>860
    path=dest/'manifest.json'
    assert not path.exists() or load(path)==rows
    save(path,rows)
    summary=dict(counts=dict(stats),validation=sorted(VALID_DAYS),rows=fingerprint(rows),
                 sessions=len({z['code'].split('@')[0] for z in rows}),source=digest(Path(__file__).with_name('practice19.json')))
    save(dest/'summary.json',summary)
    print(summary,flush=True)


if __name__=='__main__':
    assert __debug__
    create(Path(sys.argv[1]))
