"""Google FLEURS Mandarin. Sample without access to recognition outputs. CC BY 4.0."""
from pathlib import Path
from hashlib import sha256
import json,sys,tarfile,io,random,re
import soundfile as sf
import numpy as np
lite=Path(__file__).resolve().parents[2]/'lite'
sys.path.insert(0,str(lite))
from download import download,ThreadPoolExecutor

def prepare(work,part,only=False):
    conf=next(r for r in json.loads((lite/'sources.json').read_text('utf8')).values() if r['repo']=='datasets/google/fleurs')
    assert conf['revision']=='70bb2e84b976b7e960aa89f1c648e09c59f894dd'
    url='https://huggingface.co/'+conf['repo']+'/resolve/'+conf['revision']+'/'
    files=conf['files']|{
      'test.tsv':dict(size=491487,hash='3c520b03f63be24c7096021605a95a351038d541',path='data/cmn_hans_cn/test.tsv'),
      'test.tar.gz':dict(size=525346466,hash='09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166',path='data/cmn_hans_cn/audio/test.tar.gz')}
    assert part in ('train','test')
    training=part=='train'
    dest=work/('read-'+part)
    dest.mkdir(exist_ok=True)
    labels=work/'mt5'/(part+'.tsv')
    audio=work/(part+'.tar.gz')
    with ThreadPoolExecutor(8) as pool:
        for path in [labels,audio]:
            download(path,files[path.name],url,pool)
    if only:return
    records=[line.split('\t') for line in labels.read_text('utf8').splitlines()]
    rng=random.Random(84014)
    rng.shuffle(records)
    pick={}
    seen=set()
    for row in records:
        group,name,transcript=row[:3]
        if group in seen or int(row[5])>16000*(8 if training else 13):continue
        if not re.fullmatch(r'[一-鿿，。！？；、：”“\s]{10,80}',transcript):continue
        if not training and sum(x['gender']==row[-1] for x in pick.values())>=32:continue
        pick[name]=dict(code='R'+str(len(pick)),source=name,group='真人朗读',gender=row[-1],
                        original=transcript,expected=transcript)
        seen.add(group)
        if len(pick)==(320 if training else 64):break
    print('sample',part,len(pick),flush=True)
    assert len(pick)==(320 if training else 64)
    with tarfile.open(audio,'r|gz') as bundle:
        for item in bundle:
            name=Path(item.name).name
            if name not in pick or not item.isfile():continue
            row=pick[name]
            samples,sr=sf.read(io.BytesIO(bundle.extractfile(item).read()),dtype='float32')
            assert sr==16000 and samples.ndim==1 and 'sha256' not in row
            raw=np.rint(samples * 32768).clip(-32768,32767).astype('<i2').tobytes()
            row.update(sha256=sha256(raw).hexdigest(),seconds=len(raw)/32000)
            (dest/(row['code']+'.pcm')).write_bytes(raw)
    assert len({r['sha256'] for r in pick.values()})==len(pick)
    print(round(sum(r['seconds'] for r in pick.values())),flush=True)
    split=2 if training else 1
    for n in range(split):
        bank=list(pick.values())[n::split]
        (dest/f'list{n}.json').write_text(json.dumps(bank,ensure_ascii=False),'utf8')
    (dest/'manifest.json').write_text(json.dumps(list(pick.values()),ensure_ascii=False),'utf8')

if __name__=='__main__':prepare(Path(sys.argv[1]),sys.argv[2])
