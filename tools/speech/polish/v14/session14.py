"""Same references for the human transcript and real ASR. Annotation offsets CC BY-SA 4.0."""
from pathlib import Path
import hashlib,json,re,sys
import pyarrow.parquet as pq
from harvest import pcm
from talk import LABELS as PAST
from natural8 import KEEP,REPAIR
from judge import letters

# H uses speakers withheld in every training block. T and V are official test and validation clips.
from fieldtalk import LABELS as PRIOR,HELD
from session11 import LABELS as LAST
from session12 import LABELS as V12
from session13 import LABELS as V13
LABELS={
    "句首犹豫": "H1-1586:0,1 H1-1588:0,1 H2-1513:0,1 V437:0,1 V512:0,1 H0-682:0,1 H1-735:0,1 V377:0,1 H2-1987:0,1 V877:0,1 V367:0,1 H0-630:0,1 V266:0,1 H0-713:0,1 H0-577:0,1 V1128:0,1",
    "句中停顿与重说": "H1-645:8,9:11,12 H1-3061:12,13 V369:7,8 V486:5,6 H1-2320:0,3 H1-1577:1,3 V885:7,10 T593:19,20 H2-2175:0,1:8,9 T186:7,8 H2-2063:7,8 H1-60:6,7:9,10:17,18 H1-2946:12,13 H1-2313:2,4 H1-2950:0,1:34,36 H1-2458:0,1",
    "日常短句": "V717 T457 T179 T1137 H0-1497 V643 T1291 T419 V314 H0-3153 T1218 V167 T180 V854 H2-2025 T149",
    "日常长句": "T1277 V362 V611 H0-1337 T914 H2-2115 V303 H0-1341 H1-860 V290 H1-643 H0-3276 V1090 T1288 H1-622 H1-709"
}


def prepare(work):
    previous={z.split(':')[0] for z in (KEEP+' '+REPAIR+' '+' '.join(PAST.values())+' '+' '.join(PRIOR.values())+' '+' '.join(LAST.values())+' '+' '.join(V12.values())+' '+' '.join(V13.values())).split()}
    tables={}
    folder=work/'session14'
    folder.mkdir(exist_ok=True)
    seen=set()
    clips=[]
    for group,items in LABELS.items():
        assert len(items.split())==16
        for item in items.split():
            k,*spans=item.split(':')
            name,index=k.split('-') if k.startswith('H') else (k[0],k[1:])
            assert k not in previous|seen
            seen.add(k)
            file={'T':'ascend','V':'val'}.get(name,'conversation-'+name[1:])
            if file not in tables:
                tables[file]=pq.read_table(work/(file+'.parquet'))
            row=tables[file].slice(int(index),1).to_pylist()[0]
            assert row['language']=='zh' and (not k.startswith('H') or row['original_speaker_id'] in HELD)
            s=re.sub(r'\s+','',row['transcription'])
            out=s
            limit=len(s)
            for span in reversed(spans):
                l,r=map(int,span.split(','))
                assert 0<=l<r<=limit
                out=out[:l]+out[r:]
                limit=l
            assert out and (s!=out)==bool(spans)
            clips.append(dict(code=k,speaker=row['original_speaker_id'],original=s,expected=out,group=group,
                              sha256=pcm(row,folder/(k+'.pcm'))))
    (folder/'manifest.json').write_text(json.dumps(clips,ensure_ascii=False),'utf8')
    print(len(clips),sorted({r['speaker'] for r in clips}))

if __name__=='__main__':
    prepare(Path(sys.argv[1]))
