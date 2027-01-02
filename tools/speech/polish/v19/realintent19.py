"""Real corrections and false positives with a separate, small diagnostic.

Hand-selected by the assistant from transcript cues in previously unused
AliMeeting headset intervals, before collecting any ASR or polish outputs.
For the positives, the relevant section was listened to against the
annotation. The predicates are an operational test of changed intent, not a
complete edited reference, not blind human review and not a prevalence
estimate. This file has no imports from the editing pipeline.
"""
from collections import Counter
from pathlib import Path
import re,sys,unicodedata
from field19 import data,raw,digest,fingerprint,save,load,letters,h
from pauseclip19 import finish,claim,state,check
from twins19 import grid

TASK=Path(__file__).with_suffix('.json')
NAME='intent19'
LOCK='020f5400802e3c9a7fc2376f887b58e9b3e10b34aa41a150b43ad3ae2c81a346'


def definitions():
    entries=load(TASK)
    assert fingerprint(entries)==LOCK
    assert len(entries)==48 and sum(x['group']!='keep' for x in entries)==16
    assert len(set(e['pcm']for e in entries))==len(entries)
    return {e['pcm']:e for e in entries}


def outcome(text,case):
    s=unicodedata.normalize('NFKC',text).casefold()
    plain=letters(s)
    punct=re.sub(r'[^一-鿿a-z0-9?]','',s)
    def matches(t):
        return re.search(t,plain) or re.search(t,punct)
    found=all(matches(t) for t in case['required'])
    old=any(matches(t) for t in case['obsolete'])
    return found,old


def prepare(work):
    mem=state(work,('hesitatedev','hesitate19'))
    folder=work/NAME
    folder.mkdir(exist_ok=True)
    rows=[]
    for key,z in definitions().items():
        source='ali-'+z['source']
        assert z['source'] in ('Headset','Test')
        root=work/source
        k,s=z['session'],z['speaker']
        assert re.fullmatch(r'R\d+_M\d+_[A-Za-z]_SPK\d+',k+'_'+s)
        base='near_'+k+'_'+s
        a,b=z['start'],z['stop']
        items=[(lo,hi,v) for lane in grid(root/(base+'.TextGrid')).values()
                          for lo,hi,p,v in lane if lo<b and hi>a]
        assert items==sorted(items) and all(a<=lo<hi<=b for lo,hi,v in items)
        text=''.join(v for lo,hi,v in items)
        assert h(text)==z['ref']
        if z['group']!='keep':
            assert outcome(text,z)==(True,True),(k,s)
        event=dict(session=k,speaker=s,code=f'{k}_{s}@{a}-{b}',source='AliMeeting headset',
                   part=source,file=base+'.pcm',start=a,stop=b,seconds=(b-a)/16000.,
                   expected=text,turns=[dict(lo=(l-a)//16,hi=(r-a)//16,text=v)
                                        for l,r,v in items])
        accepted=claim(work,event,mem,folder)
        assert accepted and accepted['sha256']==key and raw(work,accepted)
        rows.append(accepted)
    finish(folder,rows,manualIntent=LOCK,definition=digest(TASK))
    check(work,NAME)


def score(work,version,output):
    from score19 import paired_data
    entries=definitions()
    paired,proof=paired_data(work,version,NAME)
    docs={}
    for name,key,base in [('1.8','prior','1.8'),('1.9',version,'auto')]:
        info=load(work/'oral'/key/(NAME+'.json'))
        answers=info.pop('items')
        assert fingerprint(answers)==info['outputs']
        assert info['audio']==proof['audio'] and info['prompt']==proof['inputs']
        assert info['source']==fingerprint([z['output'][base] for z in paired])
        for z,v in zip(paired,answers,strict=True):
            z['output'][name+'-preview']=v
        docs[name]=info
    by_engine={}
    case_table=[]
    for item,row in zip(data(work,NAME),paired,strict=True):
        case=entries[item['sha256']]
        assert h(row['expected'])==case['ref']
        x=row['input']
        keep=case['group']=='keep'
        record=dict(group=case['group'],id=row['id'],systems={})
        for key in ('Qwen','1.8','auto','1.8-preview','1.9-preview','4B'):
            val=row['output'][key]
            stats=by_engine.setdefault(key,Counter())
            same=letters(x)==letters(val)
            stats['n']+=1
            if keep:
                stats.update(controls=1,unchanged=int(same),exactSource=int(letters(val)==letters(row['expected'])))
                record['systems'][key]=dict(unchanged=same)
                continue
            current,old=outcome(val,case)
            raw_current,raw_old=outcome(x,case)
            resolved=current and not old
            matched=raw_current and not raw_old
            stats.update(corrections=1,retained=int(current),resolved=int(resolved),
                         retainedBoth=int(current and old),lostRequired=int(raw_current and not current),
                         resolvedFromBoth=int(raw_current and raw_old and resolved),
                         bothAtInput=int(raw_current and raw_old),newlyResolved=int(resolved and not matched),
                         unresolvedAfterChange=int(not same and not resolved))
            record['systems'][key]=dict(required=current,obsolete=old,resolved=resolved,unchanged=same)
        case_table.append(record)
    for key,t in by_engine.items():
        print(key,dict(t))
    save(output,dict(definitions=digest(TASK),lock=LOCK,annotation='assistant-selected, no independent human verification',
         method='Regex retention of target facts and absence of abandoned wording. Controls use normalized first-pass equality.',
         inputs=proof,previews=docs,systems=by_engine,byCase=case_table,script=digest(Path(__file__))))


if __name__=='__main__':
    assert __debug__
    if sys.argv[2]=='prepare':
        prepare(Path(sys.argv[1]))
    elif sys.argv[2]=='score':
        score(Path(sys.argv[1]),sys.argv[3],Path(sys.argv[4]))
    else:
        raise ValueError('expected prepare or score')
