"""Disjoint partitions. No outputs of recognizers or editors used to pick the test cases."""
import sys,io,hashlib,re,random,json
from pathlib import Path
import pyarrow.parquet as pq
from harvest import pcm
from conversations import BLOCKS
from fieldtalk import HELD
from session14 import KEEP,REPAIR,PAST,PRIOR,LAST,V12,V13,LABELS,letters
from natural8 import FILES


def h(t):return hashlib.sha256(letters(t).encode()).hexdigest()
def save(f,entries):f.write_text(json.dumps(entries,ensure_ascii=False),'utf8')
def load(f):return json.loads(f.read_text('utf8'))
SEED=151218
def conversation(w):
    randomizer=random.Random(SEED)
    blocked={z.split(':')[0] for z in (' '.join([KEEP,REPAIR]+[s for r in (PAST,PRIOR,LAST,V12,V13,LABELS) for s in r.values()])).split()}
    bank={k:[] for k in ['句首停顿','句中停顿','日常短句','日常长句']}
    train=[]
    sentences={}
    files={}
    for code,name,sha in [('T','ascend',FILES['T'][2]),('V','val',FILES['V'][2])]+[(f'H{i}-',f'conversation-{i}',r[1]) for i,r in enumerate(BLOCKS)]:
        f=w/(name+'.parquet')
        assert hashlib.sha256(f.read_bytes()).hexdigest()==sha
        files[code]=f
        table=pq.read_table(f,columns=['transcription','language','duration','original_speaker_id'])
        for i,row in enumerate(table.to_pylist()):
            text=re.sub(r'\s','',row['transcription'])
            if row['language']!='zh' or not re.fullmatch('[一-鿿]{7,78}',text):continue
            speaker=row['original_speaker_id']
            seconds=row['duration']
            key=code+str(i)
            record=dict(original=text,speaker=speaker,code=key,seconds=seconds,part=code,num=i)
            if code.startswith('H') and speaker not in HELD:
                sentences[h(text)]=text
                if 1.6<=seconds<=10:train.append(record)
                continue
            if key in blocked or not 1.6<=seconds<=11:continue
            # Only unambiguous hesitations surrounded by lexical material.
            target=re.sub('[嗯呃]+','',text)
            if len(target)<6 or '嗯'==text[-1] or '呃'==text[-1]:continue
            if text!=target:
                group='句首停顿' if text[0] in '嗯呃' else '句中停顿'
            elif re.search(r'(.{1,5})\1',text):continue
            else:group='日常短句' if len(text)<=15 else '日常长句'
            bank[group].append(dict(record,expected=target,group=group))
    seen=set(sentences)
    test=[]
    for (name,rows),limit in zip(bank.items(),(16,8,28,28),strict=True):
        print(name,len(rows),flush=True)
        randomizer.shuffle(rows)
        for r in rows:
            keys={h(r[k]) for k in ('original','expected')}
            if keys&seen:continue
            seen.update(keys)
            test.append(r)
            if sum(v['group']==name for v in test)==limit:break
    assert len(test)==80,len(test)
    randomizer.shuffle(train)
    train=train[:1100]
    save(w/'speech-train.json',list(sentences.values()))
    for name,records in [('actual15',train),('session15',test)]:
        folder=w/name
        folder.mkdir(exist_ok=True)
        for code,f in files.items():
            subset=[r for r in records if r['part']==code]
            if not subset:continue
            table=pq.read_table(f,columns=['audio'])
            for r in subset:
                r['sha256']=pcm(table.slice(r['num'],1).to_pylist()[0],folder/(r['code']+'.pcm'))
            del table
        save(folder/'manifest.json',records)
        print(name,len(records),sorted({v['speaker'] for v in records}),flush=True)
    assert not {r['speaker'] for r in train}&{r['speaker'] for r in test}
if __name__=='__main__':conversation(Path(sys.argv[1]))
