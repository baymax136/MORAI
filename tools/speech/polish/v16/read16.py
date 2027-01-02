"""A disjoint slice of FLEURS sentences, not just different takes."""
from pathlib import Path
import sys,tarfile,random,re,hashlib,json,io
import soundfile as sf
import numpy as np
from corpus15 import h,load,save,SEED
def prepare(w):
    labels=w/'mt5/test.tsv'
    corpus=w/'test.tar.gz'
    assert hashlib.sha256(corpus.read_bytes()).hexdigest()=='09d19ad18f5d7e91076880807e866cd16abd924c7052b55f71cdae91714fc166'
    assert hashlib.sha1(b'blob 491487\0'+labels.read_bytes()).hexdigest()=='3c520b03f63be24c7096021605a95a351038d541'
    folder=w/'read16'
    folder.mkdir(exist_ok=True)
    seen={h(r['original']) for r in load(w/'read-test/manifest.json')}
    seen.update(h(r['original']) for r in load(w/'read15/manifest.json'))
    seen.update(h(r.split('\t')[2]) for r in (w/'mt5/train.tsv').read_text('utf8').splitlines())
    rows=labels.read_text('utf8').splitlines()
    random.Random(161218).shuffle(rows)
    rows.sort(key=lambda line:bool(re.search('[a-zA-Z0-9]',line.split('\t')[2])))
    pick={}
    for row in rows:
        fields=row.split('\t')
        text=fields[2]
        if not re.fullmatch('[一-鿿0-9a-zA-Z，。！？；、：”“·（）、.\\s]{9,80}',text) or h(text) in seen:continue
        if int(fields[5])>16000*19 or sum(r['gender']==fields[-1] for r in pick.values())>=32:continue
        seen.add(h(text))
        pick[fields[1]]=dict(code='R'+str(len(pick)),group='真人朗读',original=text,expected=text,gender=fields[-1])
        if len(pick)==64:break
    print('new read',len(pick),flush=True)
    assert len(pick)==64
    with tarfile.open(corpus,'r|gz') as bundle:
        for item in bundle:
            name=Path(item.name).name
            if name not in pick or not item.isfile():continue
            row=pick[name]
            samples,sr=sf.read(io.BytesIO(bundle.extractfile(item).read()),dtype='float32')
            assert sr==16000 and samples.ndim==1 and 'sha256' not in row
            raw=np.rint(samples*32768).clip(-32768,32767).astype('<i2').tobytes()
            row.update(sha256=hashlib.sha256(raw).hexdigest(),seconds=len(raw)/32000)
            (folder/(row['code']+'.pcm')).write_bytes(raw)
    assert len({r['sha256'] for r in pick.values()})==64
    save(folder/'manifest.json',list(pick.values()))
if __name__=='__main__':prepare(Path(sys.argv[1]))
