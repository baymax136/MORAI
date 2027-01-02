"""Create the reserve and final evaluation panels with disjoint utterances."""
from corpus15 import h,load,save,HELD,KEEP,REPAIR,PAST,PRIOR,LAST,V12,V13,LABELS,pcm
import pyarrow.parquet as pq
from pathlib import Path
import sys,random,re,hashlib
from conversations import BLOCKS
from natural8 import FILES

def generate(w,final=False):
    rng=random.Random(161220 if final else 161219)
    per_group=24 if final else 40
    previous=load(w/'session15/manifest.json')+load(w/'session16/manifest.json')
    if final:previous+=load(w/'reserve16/manifest.json')
    skip={r['code'] for r in previous}
    skip.update(z.split(':')[0] for z in (' '.join([KEEP,REPAIR]+[s for r in (PAST,PRIOR,LAST,V12,V13,LABELS) for s in r.values()])).split())
    traintext=load(w/'speech-train.json')
    seen={h(t) for t in traintext}|{h(r[k]) for r in previous for k in ['original','expected']}
    for split in load(w/'aligned-hashes.json').values():seen.update(split)
    candidates=[[],[]]
    paths={}
    for prefix,name,checksum in [('T','ascend',FILES['T'][2]),('V','val',FILES['V'][2])]+[(f'H{i}-',f'conversation-{i}',r[1]) for i,r in enumerate(BLOCKS)]:
        file=paths[prefix]=w/(name+'.parquet')
        assert hashlib.sha256(file.read_bytes()).hexdigest()==checksum
        table=pq.read_table(file,columns=['transcription','language','duration','original_speaker_id'])
        for i,row in enumerate(table.to_pylist()):
            x=re.sub(r'\s','',row['transcription'])
            speaker=row['original_speaker_id']
            code=prefix+str(i)
            if code in skip or (prefix.startswith('H') and speaker not in HELD):continue
            if row['language']!='zh' or not (1.6<=row['duration']<=15) or not re.fullmatch('[一-鿿]{8,84}',x):continue
            # Drop only standalone hesitation sounds, never annotate from an ASR output.
            y=re.sub('[嗯呃]+','',x)
            if len(y)<7 or h(x) in seen or h(y) in seen:continue
            level=int(len(y)>=18)
            candidates[level].append(dict(original=x,expected=y,group=['对话短句','对话长句'][level],part=prefix,
                                  num=i,code=code,speaker=speaker,seconds=row['duration']))
    print('available',list(map(len,candidates)))
    records=[]
    for bucket in candidates:
        rng.shuffle(bucket)
        n=0
        for r in bucket:
            keys={h(r[k]) for k in ['original','expected']}
            if seen&keys:continue
            records.append(r)
            seen.update(keys)
            n+=1
            if n==per_group:break
        assert n==per_group,n
    dest=w/('final16' if final else 'reserve16')
    dest.mkdir(exist_ok=True)
    for code,f in paths.items():
        sub=[r for r in records if r['part']==code]
        if not sub:continue
        audio=pq.read_table(f,columns=['audio'])
        for r in sub:r['sha256']=pcm(audio.slice(r['num'],1).to_pylist()[0],dest/(r['code']+'.pcm'))
    save(dest/'manifest.json',records)
    src=load(w/'actual16/manifest.json')
    assert not {q['speaker'] for q in src}&{q['speaker'] for q in records}
    assert not {q['sha256'] for q in src+previous}&{q['sha256'] for q in records}
    print('separate',len(records),len({v['speaker'] for v in records}))
if __name__=='__main__':generate(Path(sys.argv[1]))
