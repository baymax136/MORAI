"""A second, fixed WenetSpeech evaluation after the first independent test.

No ASR or model signals enter selection. Prefer longer clips in each pool.
The original partition and its identities are preserved. Recording sessions
and speakers may still be shared. The third pool is drawn from Wenet dev.
"""
import random,sys,re,unicodedata
from pathlib import Path
import pyarrow.parquet as pq
from field19 import data,save,load,check,PACKS,write_rows,training,letters,raw,h,digest,fingerprint
from written19 import tests
from reach19 import cases

PANELS={'freshroom19':(('meeting',),2600),
        'freshweb19':(('net0','net1'),1400),
        'freshlive19':(('dev',),1200)}


def blocked(work,parent):
    lock=load(work/'lock19.json')['data']
    seen=training(work)
    used=set()
    pcm=set()
    for panel in [*lock['audio'],*lock['synthetic']]:
        for r in data(work,panel):
            seen.update(h(r[k]) for k in ('expected','original') if k in r)
            pcm.add(r['sha256'])
            if 'shard' in r:
                used.add((r['shard'],r['idx']))
    for key in lock['text']:
        if key in ('reach19','ordercheck19'):
            for r in cases(key=='ordercheck19'):
                seen.update(h(left+r[k]) for left in ('',r['context']) for k in ('draft','target'))
        else:
            seen.update(h(z[k]) for z in tests(parent,key) for k in ('input','expected'))
    for name,proof in lock['registries'].items():
        file=work/name/'registry.json'
        assert file.is_file() and digest(file)==proof['sha256'],name
        def collect(entry):
            if isinstance(entry,list):
                for x in entry:
                    collect(x)
            elif isinstance(entry,dict):
                for x in entry.values():
                    collect(x)
            elif isinstance(entry,str) and len(entry)==64:
                seen.add(entry)
        collect(load(file))
    return seen,used,pcm


def prepare(work,parent,create):
    seen,used,pcm=blocked(work,parent)
    proofs={}
    for j,(panel,(shards,n)) in enumerate(PANELS.items()):
        files={}
        choices=[]
        for key in shards:
            path=files[key]=work/(key+'.parquet')
            check(path,PACKS[key][-1])
            code='utt_id' if key=='dev' else 'sid'
            rows=pq.read_table(path,columns=['text','begin_time','end_time',code]).to_pylist()
            for idx,row in enumerate(rows):
                if (key,idx) in used:
                    continue
                t=row['end_time']-row['begin_time']
                s=unicodedata.normalize('NFKC',row['text'].strip())
                if (not 1.6<=t<=17.8 or not 10<=len(letters(s))<=90 or
                        not re.fullmatch(r'[一-鿿a-zA-Z0-9 ]+',s) or h(s) in seen):
                    continue
                choices.append(dict(shard=key,idx=idx,code=row[code],expected=s,
                                    source='WenetSpeech-'+key,band=int(len(letters(s))>=20)))
        random.Random(1902918+j).shuffle(choices)
        selected=[]
        for r in sorted(choices,key=lambda r:-r['band']):
            if h(r['expected']) in seen:
                continue
            seen.add(h(r['expected']))
            selected.append(r)
            if len(selected)==n:
                break
        assert len(selected)==n
        if create and not (work/panel/'manifest.json').exists():
            write_rows(work,panel,[dict(r) for r in selected],files)
        clips=data(work,panel)
        assert [{k:r[k] for k in selected[0]} for r in clips]==selected
        for row in clips:
            assert row['sha256'] not in pcm
            assert len(raw(work,row))==round(32000*row['seconds'])
            pcm.add(row['sha256'])
        proofs[panel]=dict(n=n,pcm=fingerprint([r['sha256'] for r in clips]),
                           refs=fingerprint([r['expected'] for r in clips]),
                           seconds=sum(x['seconds'] for x in clips),rows=fingerprint(clips),
                           longer=sum(x['band'] for x in clips))
        print(panel,n,proofs[panel]['longer'],flush=True)
    target=work/'additional19.json'
    info=dict(origin=digest(work/'lock19.json'),script=digest(Path(__file__)),audio=proofs)
    if target.exists():
        assert info==load(target)
    elif create:
        save(target,info)
    else:
        raise FileNotFoundError(target)
    return info


if __name__=='__main__':
    assert __debug__
    prepare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:] == ['create'])
