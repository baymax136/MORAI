"""Catalog spontaneous speech, independent of ASR and reference answers."""
import io,sys,re,hashlib,json,random
from pathlib import Path
from conversations import BLOCKS
import numpy as np
import pyarrow.parquet as pq
import soundfile as sf

def pcm(row,out):
    a,sr=sf.read(io.BytesIO(row['audio']['bytes']),dtype='float32')
    assert sr==16000 and a.ndim==1
    raw=np.rint(a*32768).clip(-32768,32767).astype('<i2').tobytes()
    out.write_bytes(raw)
    return hashlib.sha256(raw).hexdigest()

def catalog(work,idx):
    path=work/f'conversation-{idx}.parquet'
    assert hashlib.sha256(path.read_bytes()).hexdigest()==BLOCKS[idx][1]
    table=pq.read_table(path)
    folder=work/f'live{idx}'
    folder.mkdir(exist_ok=True)
    allrows={}
    for i,row in enumerate(table.select(['transcription','language','duration','original_speaker_id']).to_pylist()):
        x=re.sub(r'\s+','',row['transcription'])
        if row['language']!='zh' or not re.fullmatch('[一-鿿]{6,98}',x):
            continue
        code=f'{idx}-{i}'
        allrows[code]=dict(code=code,original=x,speaker=row['original_speaker_id'],seconds=row['duration'])
    picked=[]
    rng=random.Random(42951+idx)
    ids=list(allrows)
    rng.shuffle(ids)
    for limit,pattern in [(46,r'(.{2,7})\1|(.{2,5})(?:嗯|呃|那个|就是|啊|你|他|我|的|是|就)\1'),
                          (74,r'(.{2,7}).{1,5}\1|([我这那然他你想是就还去比说有个])\1'),
                          (88,'呃|嗯'),(96,'.')]:
        for code in ids:
            if len(picked)>=limit:
                break
            r=allrows[code]
            if code in picked or not 1.3<=r['seconds']<=11 or not re.search(pattern,r['original']):
                continue
            picked.append(code)
            r['sha256']=pcm(table.slice(int(code.split('-')[1]),1).to_pylist()[0],folder/(code+'.pcm'))
    (folder/'pool.json').write_text(json.dumps(allrows,ensure_ascii=False),'utf8')
    (folder/'manifest.json').write_text(json.dumps([allrows[c] for c in picked],ensure_ascii=False),'utf8')
    print(idx,len(allrows),len(picked),flush=True)

if __name__=='__main__':
    catalog(Path(sys.argv[1]),int(sys.argv[2]))
