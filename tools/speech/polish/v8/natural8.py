"""Evaluation only. ASCEND by Lovenia et al. CC BY-SA 4.0.
https://huggingface.co/datasets/CAiRE/ASCEND
The labels below identify repeated/discarded character intervals in the
published conversational transcripts. No transcript or waveform is bundled.
These annotation offsets are made available under CC BY-SA 4.0 as well.
"""
import argparse
from pathlib import Path
import re
import sys
import hashlib
import json
import io

REV='737e9800ae31be9932ba8464c80366559bd28424'
FILES={
    'T':('test',105756434,'a4c81d2b5ed6124f052089a695972808c16e0ce0c365ec9773c5d1a8fcf043a7'),
    'V':('validation',106532266,'3bdec53d2abfd3dd4f0d86a6df4e27e60f20660edc9b66055ae0ef8ec05cf7e2')
}
REPAIR="""T7:2,4 T97:0,1 T99:12,13 T202:1,3 T231:5,7 T338:0,1 T385:3,5 T483:0,3 T539:0,1 T642:1,3 T728:3,5 T749:3,4 T834:5,6 T864:0,1 T943:0,4 T965:4,6 T1043:0,1 T1097:0,1 V14:2,3 V69:0,1 V114:14,18 V154:12,13 V155:14,15 V210:11,12 V215:2,4 V233:23,24 V235:3,4 V452:7,11 V541:12,13 V574:1,3 V642:9,10 V644:8,9 V646:3,4 V739:2,4 V770:5,6 V792:5,7 V820:11,12 V834:0,3 V844:0,1 V845:6,7 V902:17,18 V952:0,1 V999:2,3 V1060:17,18 V1069:0,1 V1070:0,1 V1079:0,2 V1104:1,2"""
KEEP="""T200 T839 T858 T1063 T1303 V19 V20 V73 V267 V274 V648 V693 V882 V1042 V1105 T688"""


def prepare(work):
    sys.path[:0]=[str(work/'arrow'),str(Path(__file__).resolve().parents[2]/'lite')]
    from download import download,ThreadPoolExecutor
    import pyarrow.parquet as pq
    import numpy as np
    import soundfile as sf
    folder=work/'natural'
    folder.mkdir(exist_ok=True)
    records={}
    labels=REPAIR.split()+KEEP.split()
    for key,(part,size,digest) in FILES.items():
        source=work/('ascend.parquet' if key=='T' else 'val.parquet')
        with ThreadPoolExecutor(5) as pool:
            download(source,dict(path=f'main/{part}-00000-of-00001.parquet',size=size,hash=digest),
                     'https://huggingface.co/datasets/CAiRE/ASCEND/resolve/'+REV+'/',pool)
        table=pq.read_table(source,columns=['transcription','audio','language'])
        for item in labels:
            code,_,indices=item.partition(':')
            if code[0]!=key:
                continue
            row=table.slice(int(code[1:]),1).to_pylist()[0]
            x=re.sub(r'\s','',row['transcription'])
            assert row['language']=='zh'
            y=x
            if indices:
                i,j=map(int,indices.split(','))
                if not (x[i:j]==x[j:2*j-i] or x[i:j]==x[max(0,2*i-j):i] or code in ('V739','V114','V834')):
                    raise ValueError('Check correction '+code)
                y=x[:i]+x[j:]
            samples,rate=sf.read(io.BytesIO(row['audio']['bytes']),dtype='float32')
            if rate!=16000 or samples.ndim!=1:
                raise ValueError(f'Unexpected source {rate} {samples.ndim}')
            raw=np.rint(samples*32768).clip(-32768,32767).astype('<i2').tobytes()
            (folder/(code+'.pcm')).write_bytes(raw)
            records[code]=dict(code=code,original=x,expected=y,group='自然重复' if indices else '保留对照',
                               sha256=hashlib.sha256(raw).hexdigest())
    assert len(records)==64
    (folder/'manifest.json').write_text(json.dumps(list(records.values()),ensure_ascii=False),'utf8')
    print('ASCEND',len(records))


if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('work',type=Path)
    prepare(p.parse_args().work)
