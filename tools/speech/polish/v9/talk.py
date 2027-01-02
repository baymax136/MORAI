"""New conversational benchmark. ASCEND by Lovenia et al., CC BY-SA 4.0.
The annotation offsets are our own under CC BY-SA 4.0. No training on this corpus.
https://huggingface.co/datasets/CAiRE/ASCEND
"""
from natural8 import REV, FILES, REPAIR, KEEP
from pathlib import Path
import json,sys
import hashlib
import re
import io

LABELS={
    '自然重复':'T223:0,1:3,9 T326:2,5 T420:9,10 T950:6,8 T1040:0,3:10,11 T1059:4,6 T1074:0,1:4,5 V326:8,9 V361:7,8 V389:7,8 V450:17,18 V656:2,3 V772:0,3 V794:0,1:8,9 V1017:5,7 V1092:3,4',
    '中途重说':'T674:0,6 T744:0,2 T825:2,6 T830:0,5 T869:4,6:12,14 T1000:0,3 V150:7,10 V165:0,3 V283:0,3 V376:9,10:14,17 V514:2,11:15,19 V564:17,20 V657:0,4 V858:11,15 V971:2,5 V746:16,17:23,24:25,26',
    '犹豫音':'T91:0,1 T280:0,1 T302:0,1 T490:0,1 T1257:0,1 V49:0,1 V56:0,1 V268:0,1 V400:0,1 V402:0,1 V117:9,10 V126:11,12 V352:2,3 V741:5,6 V923:9,10 V924:2,3',
    '保留对照':'T34 T479 T809 T845 T1190 V324 V401 V424 V666 V71 V141 V311 V442 V815 V863 V1118',
}


def prepare(work):
    sys.path[:0]=[str(work/'arrow'),str(Path(__file__).resolve().parents[2]/'lite')]
    from download import download,ThreadPoolExecutor
    import pyarrow.parquet as pq
    import numpy as np
    import soundfile as sf
    folder=work/'talk'
    folder.mkdir(exist_ok=True)
    records={}
    labels={entry:k for k,row in LABELS.items() for entry in row.split()}
    used={z.split(':')[0] for z in (REPAIR+' '+KEEP).split()}
    for key,(part,size,digest) in FILES.items():
        source=work/('ascend.parquet' if key=='T' else 'val.parquet')
        with ThreadPoolExecutor(5) as pool:
            download(source,dict(path=f'main/{part}-00000-of-00001.parquet',size=size,hash=digest),
                     'https://huggingface.co/datasets/CAiRE/ASCEND/resolve/'+REV+'/',pool)
        table=pq.read_table(source,columns=['transcription','audio','language'])
        for item in labels:
            code,*indices=item.split(':')
            if code in used or code in records and code[0]==key:
                raise ValueError('Repeated item')
            if code[0]!=key:
                continue
            row=table.slice(int(code[1:]),1).to_pylist()[0]
            x=re.sub(r'\s','',row['transcription'])
            assert row['language']=='zh'
            y=x
            stop=len(x)
            for span in reversed(indices):
                i,j=map(int,span.split(','))
                assert 0<=i<j<=stop
                y=y[:i]+y[j:]
                stop=i
            samples,rate=sf.read(io.BytesIO(row['audio']['bytes']),dtype='float32')
            if rate!=16000 or samples.ndim!=1:
                raise ValueError(f'Unexpected source {rate} {samples.ndim}')
            raw=np.rint(samples*32768).clip(-32768,32767).astype('<i2').tobytes()
            (folder/(code+'.pcm')).write_bytes(raw)
            records[code]=dict(code=code,original=x,expected=y,group=labels[item],
                               sha256=hashlib.sha256(raw).hexdigest())
    assert len(records)==64
    (folder/'manifest.json').write_text(json.dumps(list(records.values()),ensure_ascii=False),'utf8')
    print('ASCEND',len(records))


if __name__=='__main__':
    import argparse
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    prepare(p.parse_args().work)
