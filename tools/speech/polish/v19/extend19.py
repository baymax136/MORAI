"""Expand only the supervision side. Preserve conversation dates and close-mic holdouts."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import argparse,hashlib,re,tarfile
import soundfile as sf
from field19 import h,data,save,load,letters,digest,fingerprint,samples
from practice19 import VALID_DAYS,groups
from integrity19 import TRAIN,CALIBRATE,CONFIRM
from sources19 import download
from far19 import grid
from download import verify

ROOT=Path(__file__).resolve().parent
PANELS={'reading':'aishelltrain','conversation':'conference19'}


def files(name):
    cfg=load(ROOT/'extend19.json')[name]
    prefix='https://huggingface.co/datasets/AISHELL/AISHELL-'+('1' if name=='reading' else '4')+'/resolve/'
    byfile={Path(v['path']).name:v for v in cfg['files']}
    assert len(byfile)==len(cfg['files'])
    if name=='conversation':
        assert {k[:-5] for k in byfile if k.endswith('.flac')}=={k[:-9] for k in byfile if k.endswith('.TextGrid')}
        assert all(k.split('_')[0] not in VALID_DAYS for k in byfile)
    return prefix+cfg['revision']+'/',byfile


def fetch(work,which):
    with ThreadPoolExecutor(7) as pool,ThreadPoolExecutor(3) as workers:
        for name in which:
            directory=work/'extension'/name
            directory.mkdir(exist_ok=True,parents=True)
            url,table=files(name)
            def get(key):
                download(directory/key,table[key],url,pool)
            list(workers.map(get,sorted(table,key=lambda k:table[k]['size'])))


def readings(work,deny):
    from mandarin19 import FILES
    index=work/'ai-source/aishell_transcript_v0.8.txt'
    size,sha=FILES['data_aishell/transcript/aishell_transcript_v0.8.txt']
    assert verify(index,dict(size=size,hash=sha))
    text={a:''.join(b) for a,*b in map(str.split,index.read_text('utf8').splitlines())}
    for name,record in files('reading')[1].items():
        path=work/'extension/reading'/name
        assert verify(path,record)
        with tarfile.open(path,'r|gz') as stream:
            for item in stream:
                if not item.isfile() or not item.name.endswith('.wav'):
                    continue
                _,split,speaker,filename=('/'+item.name).rsplit('/',3)
                if split!='train':
                    continue
                assert speaker==name.split('.')[0] and int(h(speaker)[:5],16)%19>=3
                key=Path(filename).stem
                target=text.get(key,'')
                if not re.fullmatch('[一-鿿]{7,72}',target) or h(target) in deny:
                    continue
                assert re.fullmatch('BAC[0-9]+S[0-9]+W[0-9]+',key)
                pcm=samples(stream.extractfile(item).read())
                if not 24000<len(pcm)<=19*32000:
                    continue
                yield pcm,dict(source='AISHELL-1-train',code=key,speaker=speaker,expected=target,split='train')


def conversations(work,deny):
    table=files('conversation')[1]
    for name in sorted(table):
        if not name.endswith('.flac'):
            continue
        path=work/'extension/conversation'/name
        intervals=path.with_suffix('.TextGrid')
        day=name.split('_')[0]
        assert verify(path,table[name]) and verify(intervals,table[intervals.name])
        assert day not in VALID_DAYS and table[name]['path'].startswith('train_')
        with sf.SoundFile(path) as f:
            assert f.channels==8 and f.samplerate==16000
            for group in groups(grid(intervals)):
                start,stop=group[0][0],group[-1][1]
                a=start-min((start-group[0][4])//2,2560)
                b=stop+min((group[-1][5]-stop)//2,3200)
                target=''.join(z[3] for z in group)
                n=len(letters(target))
                if not (1.4*16000<=b-a<=16*16000 and 6<=n<=90 and 1.65<=n*16000/(b-a)<=8.6):
                    continue
                if h(target) in deny:
                    continue
                assert 0<=a<b<=len(f)
                key=path.stem+f'@{a}-{b}'
                f.seek(a)
                channel=int(h(key)[:6],16)%8
                pcm=f.read(b-a,dtype='int16')[:,channel].astype('<i2').tobytes()
                yield pcm,dict(source='AISHELL-4-train',code=key,speaker=path.stem+'-'+str(group[0][2]),
                               expected=target,channel=channel,split='train',day=day,start=a,stop=b)


def prepare(work,name):
    pool=work/'extension'
    panel=PANELS[name]
    directory=pool/panel
    directory.mkdir(exist_ok=True,parents=True)
    blocked=set()
    used=set()
    for tag in TRAIN+CALIBRATE+CONFIRM:
        rows=data(work,tag)
        used.update(r['sha256'] for r in rows)
        blocked.update(h(r['expected']) for r in rows)
    if name=='conversation':
        rows=data(pool,PANELS['reading'])
        blocked.update(h(r['expected']) for r in rows)
        used.update(r['sha256'] for r in rows)
    key=directory/'manifest.json'
    seen=[]
    for pcm,row in (readings if name=='reading' else conversations)(work,blocked):
        sha=hashlib.sha256(pcm).hexdigest()
        target=h(row['expected'])
        assert sha not in used and target not in blocked
        used.add(sha)
        blocked.add(target)
        path=directory/(row['code']+'.pcm')
        if not path.exists() or digest(path)!=sha:
            path.write_bytes(pcm)
        seen.append(dict(row,audio=panel+'/'+path.name,sha256=sha,seconds=len(pcm)/32000.))
        if len(seen)%1000==0:
            print(name,len(seen),flush=True)
    assert len(seen)>1000
    seen.sort(key=lambda z:z['code'])
    if key.exists():
        assert load(key)==seen
    else:
        save(key,seen)
    print('ready',name,len(seen),len({s['speaker'] for s in seen}),round(sum(s['seconds'] for s in seen),2),
          fingerprint(seen),flush=True)


if __name__=='__main__':
    assert __debug__
    cli=argparse.ArgumentParser()
    cli.add_argument('work',type=Path)
    cli.add_argument('task',choices=['fetch','prepare'])
    cli.add_argument('panels',nargs='+',choices=PANELS)
    args=cli.parse_args()
    if args.task=='fetch':
        fetch(args.work,args.panels)
    else:
        for name in args.panels:
            prepare(args.work,name)

