"""Secondary metric. Keep raw leaderboard untouched. Count punctuation inside numbers."""
from pathlib import Path
from collections import Counter
import json,sys,re,unicodedata
from sixteenth import Editor
from fifteenth import Editor as Prior
from quantities import typeset
from controls14 import read,fingerprint
from bench5 import distance,metrics
from judge import letters
from diagnose16 import cause
from hashlib import sha256

def neutral(x):
    t=typeset(unicodedata.normalize('NFKC',x).casefold())
    # Encode meaningful number marks before removing prose punctuation.
    return letters(re.sub(r'(?<=\d)\.(?=\d)','点',t).replace('%','百分号'))

def measure(w,old,root):
    model=Editor(root/'model',backend='cuda')
    prior=Prior(old/'model')
    results={}
    for panel in ('reserve16','session16','read16','session15','read15'):
        records=read(w/panel/'manifest.json')
        data=read(w/(panel+'-ctrl.json'))
        assert data['fingerprint']==fingerprint(data['drafts'])
        for src in ('small','large'):
            name=panel+'-'+src
            raw=read(root/(name+'.json'))
            assert data['fingerprint']==raw['inputs']
            diff=Counter()
            cases=[]
            for i,(x,r) in enumerate(zip(data['drafts'][src],records,strict=True)):
                audio=(w/panel/(r['code']+'.pcm')).read_bytes()
                assert sha256(audio).hexdigest()==r['sha256']
                kw=dict(segments=[dict(start=0,end=len(audio)/32,text=x)],pcm=audio)
                got,stats=model.analyze(x,**kw)
                former=prior.analyze(x,**kw)[0]
                assert not stats.get('semanticFallback')
                ctl=data['control'].get(src+str(i),{}).get('text','')
                ref=r['expected']
                cases.append(dict(input=x,expected=ref,output={'asr':x,'1.6':got,'1.5':former,'4B':ctl}))
                diff['different']+=int(got!=former)
                diff['differentContent']+=int(letters(got)!=letters(former))
                if not letters(got)==letters(x):
                    delta=distance(letters(got),letters(ref))-distance(letters(x),letters(ref))
                    if neutral(x)==neutral(got):
                        diff['typography']+=1
                        diff['typeDelta']+=delta
                    else:
                        d=distance(neutral(got),neutral(ref))-distance(neutral(x),neutral(ref))
                        why=cause(neutral(x),neutral(got),stats)
                        diff[why+'Loss']+=max(0,d)
                        diff[why+'Gain']+=max(0,-d)
            for k in cases[0]['output']:assert metrics(cases,k,letters)==raw['summary']['all'][k]
            result={k:metrics(cases,k,neutral) for k in cases[0]['output']}
            results[name]=dict(analysis=diff,normalized=result)
            print(name,{k:v['edits'] for k,v in result.items()},dict(diff),flush=True)
    (root/'typography.json').write_text(json.dumps(results,indent=2),'utf8')
if __name__=='__main__':measure(*map(Path,sys.argv[1:]))
