"""Pair quality results using the same normalized CER and gap alignment as 2.0."""
from pathlib import Path
import sys, json, re
from collections import Counter, defaultdict
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from recognize import rows, resume, digest
from compare import build_id
from notation import surface, compact
from review import changes
from evidence import needs_recheck
sys.path.insert(0,str(HERE.parents[1]/'polish'/'v17'))
from bench17 import fingerprint,letters
from score17 import align, omissions, exact_span

PANELS = {
    'paired19':'02 09 07 16', 'other19':'08 23', 'meetingDev':'M',
    'speech20':'19 14 06 13', 'meeting20':'N', 'dev20':'D',
    'fresh':'17 21'
}
HAN=re.compile('[一-鿿]+')
LABELS=('raw','voice','sayit')


def historical(root, data):
    lock=json.loads((root/'morai-polish-19/evaluation/lock.json').read_text('utf8'))['audio']
    proof={}
    for key,codes in [('chatshow19','02 09'),('livemix19','07 16')]:
        packed=[z for code in codes.split() for z in data[code]]
        packed.sort(key=lambda z:digest(letters('selector19/'+z[0]['code'])))
        entry={label:fingerprint([row[i][k] for row in packed])
               for label,i,k in [('audio',0,'sha256'), ('labels',0,'expected'), ('inputs',1,'text')]}
        proof[key]=dict(n=len(packed),match={k:lock[key][k]==v for k,v in entry.items()},**entry)
    previous=json.loads((root/'morai-polish-20/evaluation/results.json').read_text('utf8'))['voice']['primary']
    for name,check in previous.items():
        clips=[r[0] for r in data[name]]
        entry={'source':fingerprint(clips),'pcm':fingerprint([c['sha256'] for c in clips]),
               'inputs':fingerprint([r[1]['text'] for r in data[name]])}
        proof['v20-'+name]=dict(n=len(clips),match={k:check[k]==v for k,v in entry.items()},**entry)
    return proof


def read(work, verify=True, partial=False):
    builds={tag:build_id(tag) for tag in LABELS[1:]}
    data={};summary={};seen=set();text=set()
    for panel,seq in PANELS.items():
        for key in seq.split():
            clips=rows(work,key)
            drafts=resume(work/f'spoken-{key}.jsonl')
            assert all(c['sha256']==x['sha256'] for c,x in zip(clips,drafts,strict=True))
            stamps={'pcm':fingerprint([c['sha256'] for c in clips]),
                    'reference':fingerprint([c['expected'] for c in clips]),
                    'raw':fingerprint([d['text'] for d in drafts])}
            cols=[]
            for name in LABELS[1:]:
                f=work/f'{name}-{key}.jsonl'
                try:
                    items=resume(f)
                except (OSError,ValueError):
                    if not partial:raise
                    items=[]
                if partial and len(items)!=len(drafts):
                    items=drafts
                else:
                    assert all(x['key']==digest(d['text']) for x,d in zip(items,drafts,strict=True))
                    if verify:assert all(x['build']==builds[name] for x in items)
                    stamps[name]=fingerprint([x['text'] for x in items])
                cols.append(items)
            accepted=[]
            for row in zip(clips,drafts,*cols,strict=True):
                ref=letters(row[0]['expected'])
                sha=row[0]['sha256']
                assert ref
                if panel=='fresh' and (sha in seen or ref in text):
                    continue
                assert sha not in seen and ref not in text,'prior panel overlap'
                seen.add(sha);text.add(ref)
                accepted.append(row)
            summary[key]=dict(**stamps,decoded=len(clips),unique=len(accepted),excluded=len(clips)-len(accepted))
            data[key]=accepted
    return data,summary,builds


def metrics(clip,raw,voice,sayit):
    ref=letters(clip['expected'])
    base=letters(raw['text'])
    old,idx,_=align(ref,base)
    gaps=[(a,b) for a,b in omissions(idx) if HAN.fullmatch(ref[a:b])]
    out={}
    for label,row in zip(LABELS,(raw,voice,sayit)):
        current=letters(row['text'])
        dist,path=(old,idx) if current==base else align(ref,current)[:2]
        correct=sum(exact_span(path,a,b) for a,b in gaps)
        conventional=letters(surface(raw['text'],speech=True))
        out[label]=Counter(n=1,notationOnly=int(base!=current and current==conventional),
          changedBeyondNotation=int(current!=base and current!=conventional),
          cleanBeyondNotation=int(old==0 and dist>0 and current!=conventional),seconds=clip['seconds'],characters=len(ref),errors=dist,
          better=int(dist<old),worse=int(dist>old),correct=int(dist==0),draftCorrect=int(old==0),
          damage=int(old==0 and dist>0),changed=int(base!=current),gaps=len(gaps),recovered=correct,
          improvedGaps=correct if dist<old else 0,empty=int(not current),
          failed=int(row.get('mode')=='failed'),fallback=int(row.get('mode')=='review'),
          incomplete=int(row.get('reason','').startswith('整理未完成')))
    return out


def summary(count):
    return dict(count,seconds=round(count['seconds'],3),cer=round(100*count['errors']/count['characters'],6))



def review_score(work, code, data):
    """Measure notices separately. Do NOT count any suggestion as an edit."""
    extra=resume(work/f'alternate-{code}.jsonl')
    drafts=resume(work/f'spoken-{code}.jsonl')
    assert all(x['sha256']==y['sha256'] and x['source']==digest(y['text'])
               for x,y in zip(extra,drafts,strict=True))
    views={x['sha256']:x['extra'] for x in extra}
    totals=Counter()
    for clip,draft,*_ in data:
        src=draft['text']
        ref=letters(clip['expected'])
        base=letters(src)
        old,path,_=align(ref,base)
        gaps=[(a,b) for a,b in omissions(path) if HAN.fullmatch(ref[a:b])]
        original=views[clip['sha256']]
        hits=changes(src,original)
        totals.update(n=1,covered=int(bool(original)),notices=len(hits),
                      alerted=int(bool(hits)),cleanAlert=int(old==0 and bool(hits)),
                      improving=0,worsening=0,equal=0,multi=0,multiBetter=0,restorable=0)
        if not hits:continue
        assert base==compact(src),'ambiguous review coordinates'
        found=set()
        for hit in hits:
            a,b,w=hit['start'],hit['end'],hit['word']
            new=base[:a]+w+base[b:]
            distance,now,_=align(ref,new)
            totals['improving' if distance<old else 'worsening' if distance>old else 'equal']+=1
            if len(w)-(b-a)>=2:
                totals['multi']+=1
                totals['multiBetter']+=int(distance<old)
            if distance<old:
                found.update((i,j) for i,j in gaps if exact_span(now,i,j))
        totals['restorable']+=len(found)
    return totals

def score(work,root,partial=False):
    data,panels,builds=read(work,partial=partial)
    history=historical(root,data)
    assert all(v['match'].get('audio',True) and v['match'].get('pcm',True)
               and v['match'].get('labels',True) for v in history.values())
    groups=defaultdict(lambda:defaultdict(Counter))
    decisions=defaultdict(Counter)
    audit=defaultdict(Counter)
    for panel,seq in PANELS.items():
        for code in seq.split():
            if not partial:
                notices=review_score(work,code,data[code])
                for group in ([panel] if panel=='fresh' else [panel,'previous']):
                    audit[group].update(notices)
            for row in data[code]:
                # compare.py shares this path only when no targeted acoustic probe fired.
                assert not needs_recheck(row[1]['text']), 'rerun the actual audio path for this clip'
                result=metrics(*row)
                for group in ([panel] if panel=='fresh' else [panel,'previous']):
                    for tag,value in result.items():
                        groups[group][tag].update(value)
                    decisions[group][row[2].get('mode','pending')]+=1
    return dict(builds=builds,history=history,panels=panels,decisions=decisions,audit=audit,
                groups={g:{k:summary(v) for k,v in group.items()} for g,group in groups.items()})


if __name__=='__main__':
    w,root=map(Path,sys.argv[1:3])
    partial='partial' in sys.argv
    result=score(w,root,partial)
    if not partial:
        (w/'quality.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf8')
    for k,v in result['history'].items():print(k,v['match'])
    for group in ('paired19','previous','fresh'):
        print(group,result['decisions'][group],result['audit'].get(group))
        for k,v in result['groups'][group].items():
            print(k,*(v[x] for x in ('n','cer','better','worse','draftCorrect','damage','gaps','recovered','failed','incomplete')))
