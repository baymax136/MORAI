"""Prepare clean single-speaker turns from the AISHELL-4 *train* split (SLR111).

The only cross-split operation is exclusion by digest. Partition by recording
day before training. No eval-room utterances or synthetic gap targets.
"""
from collections import Counter
import argparse,hashlib,re
from pathlib import Path
import soundfile as sf

from field19 import data,save,load,letters,h,fingerprint
from sources19 import download
from download import verify
from far19 import grid

VALID_DAYS={'20200709','20200620','20200806'}
DENY=('speech19 fleurstrain foreigntrain aishelltrain archive dev19 switchdev briskdev '
      'pausedev fardev meeting19 net19 read19 switch19 hall19 overlap19 brisk19 pause19 '
      'roomcheck19 webcheck19 readcheck19 mixcheck19').split()


def groups(turns):
    """Reject overlaps, including those that straddle a short speaker turn."""
    end=0
    group=[]
    for j,(a,b,speaker,text) in enumerate(turns):
        left=end
        end=max(end,b)
        right=turns[j+1][0] if j+1<len(turns) else b
        valid=(left<=a<b<=right and re.fullmatch(r"[一-鿿a-zA-Z，、！。？,.!?\s]+",text)
               and b-a<15.5*16000)
        if group and (not valid or speaker!=group[-1][2] or a-group[-1][1]>10880
                      or b-group[0][0]>11.8*16000 or len(''.join(t[3] for t in group))+len(text)>68):
            yield group
            group=[]
        if valid:
            group.append((a,b,speaker,text,left,right))
    if group:
        yield group


def select(work,must_have_audio=False):
    spec=load(Path(__file__).with_name('practice19.json'))
    meta={Path(it['path']).name:it for it in spec['files']}
    assert len(meta)==len(spec['files']) and all(it['path'].startswith('train_') for it in meta.values())
    seen=set()
    wave=set()
    for key in DENY+['headdev','arraydev','head19','array19']:
        for r in data(work,key):
            seen.add(h(letters(r['expected'])))
            wave.add(r['sha256'])
    base=work/'practice19'
    folder=work/'conference19'
    if must_have_audio:
        folder.mkdir(exist_ok=True)
    rows=[]
    stats=Counter()
    for key in sorted(meta):
        if not key.endswith('.TextGrid'):
            continue
        f=base/key
        assert verify(f,meta[key]),key
        source=f.with_suffix('.flac')
        date=f.stem.split('_')[0]
        split='validation' if date in VALID_DAYS else 'train'
        part=[]
        for group in groups(grid(f)):
            start,stop=group[0][0],group[-1][1]
            a=start-min((start-group[0][4])//2,2560)
            b=stop+min((group[-1][5]-stop)//2,3200)
            target=''.join(z[3] for z in group)
            n=len(letters(target))
            seconds=(b-a)/16000.
            if not (1.4<=seconds<=16 and 6<=n<=90 and 1.65<=n/seconds<=8.6):
                continue
            deny=h(letters(target))
            if deny in seen:
                continue
            seen.add(deny)
            code=f'{f.stem}@{a}-{b}'
            part.append(dict(source='AISHELL-4-train',code=code,file=f.stem,split=split,day=date,
                             start=a,stop=b,expected=target,seconds=seconds,intervals=len(group),
                             speaker=f.stem+'-'+str(group[0][2]),audio='conference19/'+code+'.pcm'))
            stats.update({split:1,split+'/samples':b-a,split+'/characters':n})
        if must_have_audio:
            assert verify(source,meta[source.name]),key
            with sf.SoundFile(source) as clip:
                assert clip.channels==8 and clip.samplerate==16000
                for row in part:
                    a,b=row['start'],row['stop']
                    assert 0<=a<b<=len(clip)
                    clip.seek(a)
                    pcm=clip.read(b-a,dtype='int16')[:,0].astype('<i2').tobytes()
                    assert len(pcm)==2*(b-a)
                    sha=hashlib.sha256(pcm).hexdigest()
                    assert sha not in wave
                    wave.add(sha)
                    row.update(sha256=sha)
                    (work/row['audio']).write_bytes(pcm)
            print('session',f.stem,len(part),flush=True)
        rows+=part
    assert set(r['day'] for r in rows if r['split']=='validation')==VALID_DAYS
    print('split',stats,flush=True)
    if must_have_audio:
        save(folder/'manifest.json',rows)
        save(folder/'summary.json',dict(counts=dict(stats),sessions=len(meta)//2,validation=sorted(VALID_DAYS),
             key=fingerprint([(r['code'],r['expected'],r['sha256']) for r in rows])))


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('--count',action='store_true')
    args=cli.parse_args()
    select(args.work,not args.count)
