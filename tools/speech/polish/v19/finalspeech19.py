"""Fresh, unmodified WenetSpeech clips for confirmation after the two previous trials.

Screen on metadata, transcript length and prior use alone. Exclude exact PCM,
normalized text, row and timestamp overlap within a source. This does not
guarantee speaker independence. Exports contain aggregate fingerprints only.
"""
from pathlib import Path
from collections import Counter,defaultdict
import hashlib,re,sys,unicodedata,random
import pyarrow.parquet as pq
from field19 import samples,data,save,load,letters,write_rows,raw,check,h,digest,fingerprint,PACKS
from additional19 import blocked,PANELS

EXTRA=(*PANELS,'turnreserve19','arrayreserve19','crowdreserve19')
FINAL={'latestroom19':(('meeting',),1900),
       'latestnet19':(('net0','net1'),4200),
       'latestlive19':(('dev',),5500)}
SEED=191246319


def span(r):
    code=r.get('utt_id',r.get('sid'))
    session=re.sub(r'_S[0-9]+$','',code)
    return session,r['begin_time'],r['end_time'],code


def exclusions(work,parent):
    refs,used,pcm=blocked(work,parent)
    for name in EXTRA:
        for r in data(work,name):
            refs.add(h(r['expected']))
            pcm.add(r['sha256'])
            if 'shard'in r:
                used.add((r['shard'],r['idx']))
    return refs,used,pcm


def ambiguous_ids(path,candidates):
    """Identical PCM may have different containers, row IDs and transcripts.

    Remove *all* copies when choosing from dev. This check precedes recognition.
    """
    ids={row[1] for row in candidates}
    by_hash=defaultdict(list)
    offset=0
    pf=pq.ParquetFile(path)
    for part in range(pf.num_row_groups):
        table=pf.read_row_group(part,columns=['audio'])
        for j in range(len(table)):
            if j+offset in ids:
                pcm=samples(table.slice(j,1).to_pylist()[0]['audio']['bytes'])
                by_hash[hashlib.sha256(pcm).digest()].append(j+offset)
        offset+=len(table)
    return {i for siblings in by_hash.values() if len(siblings)>1 for i in siblings}


def prepare(work,parent,create=False):
    seen,used,pcm=exclusions(work,parent)
    timeline=defaultdict(list)
    shards={}
    for key in ('meeting','dev','net0','net1'):
        path=work/(key+'.parquet')
        check(path,PACKS[key][-1])
        code='utt_id' if key=='dev' else 'sid'
        items=pq.read_table(path,columns=[code,'text','begin_time','end_time']).to_pylist()
        shards[key]=items
        for i,r in enumerate(items):
            if (key,i) in used:
                session,lo,hi,_=span(r)
                timeline[session].append((lo,hi))
    proof={}
    for step,(name,(parts,n)) in enumerate(FINAL.items()):
        candidates=[]
        for part in parts:
            for i,r in enumerate(shards[part]):
                if (part,i) in used:
                    continue
                session,lo,hi,code=span(r)
                text=unicodedata.normalize('NFKC',r['text'].strip())
                if (not 1.6<=hi-lo<=17.8 or not 8<=len(letters(text))<=90 or
                        re.fullmatch('[一-鿿a-zA-Z0-9 ]+',text) is None or h(text) in seen):
                    continue
                candidates.append((part,i,text,session,lo,hi,code))
        random.Random(SEED+step).shuffle(candidates)
        invalid=ambiguous_ids(work/'dev.parquet',candidates) if parts==('dev',) else set()
        items=[]
        for key,i,text,session,lo,hi,code in sorted(candidates,key=lambda z:len(letters(z[2]))<20):
            if i in invalid or h(text) in seen or any(lo<b and hi>a for a,b in timeline[session]):
                continue
            seen.add(h(text))
            timeline[session].append((lo,hi))
            items.append(dict(shard=key,idx=i,source='WenetSpeech-'+key,code=code,
                              expected=text,band=int(len(letters(text))>=20)))
            if len(items)==n:
                break
        assert len(items)==n,(name,len(items))
        if create and not (work/name/'manifest.json').is_file():
            write_rows(work,name,[dict(z)for z in items],{k:work/(k+'.parquet')for k in parts})
        rows=data(work,name)
        assert [{k:r[k]for k in items[0]} for r in rows]==items
        for r in rows:
            assert r['sha256'] not in pcm and len(raw(work,r))==round(32000*r['seconds'])
            pcm.add(r['sha256'])
        proof[name]=dict(n=n,duplicates=len(invalid),longer=sum(r['band'] for r in rows),source=Counter(r['shard']for r in rows),
                         seconds=round(sum(r['seconds']for r in rows),3),manifest=fingerprint(rows),
                         pcm=fingerprint([r['sha256']for r in rows]),text=fingerprint([r['expected']for r in rows]))
        print(name,n,proof[name]['seconds'],proof[name]['longer'],flush=True)
    meta=dict(first=digest(work/'lock19.json'),second=digest(work/'confirmation19.json'),
              selector=digest(Path(__file__)),panels=proof)
    dst=work/'finalspeech19.json'
    if create and not dst.is_file():
        save(dst,meta)
    assert load(dst)==meta
    return meta


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    prepare(Path(sys.argv[1]),Path(sys.argv[2]),sys.argv[3:]==['create'])

