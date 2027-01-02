"""Post-review check. Select untouched FLEURS Mandarin dev sentences by fixed hash.
No test answers are available to the proposal/recognition runtime."""
from controls14 import read,fingerprint
from compare import sayit
from argparse import Namespace
from pathlib import Path
from bench5 import metrics
from judge import letters
from data15 import blocked,h
from senses14 import PAIRS
from phonetic13 import Index,fixed,HAN
import re,sys,json,hashlib

def make(w):
    from train import fetch
    fetch(w/'mt5',False,True)
    idx=Index(w/'readings.gz')
    seen=set()
    for values in read(w/'real-hashes.json').values():seen.update(values)
    avoid=blocked()|set(PAIRS)
    texts=read(w/'speech-train.json')+[r.split('\t')[2] for r in (w/'mt5/train.tsv').read_text('utf8').splitlines()]
    for r in read(w/'actual15/asr.json'):texts.append(r['segments'][0]['text'])
    avoid.update(s[i:i+2] for s in texts for i in range(len(s)-1))
    pool=sorted({r.split('\t')[2] for r in (w/'mt5/dev.tsv').read_text('utf8').splitlines()},key=h)
    rows=[]
    for s in pool:
        if h(s) in seen or not 10<=len(s)<=75 or re.search('[a-zA-Z0-9]',s):continue
        items=[]
        for i in range(len(s)-1):
            y=s[i:i+2]
            if (y in avoid or not HAN.fullmatch(y) or y not in idx.words or fixed(y)):continue
            for x in idx.matches.get(idx.read(y),()):
                if x==y or fixed(x) or x in avoid or x in s:continue
                draft=s[:i]+x+s[i+2:]
                if h(draft) not in seen:items.append((idx.words[y],idx.words[x],h(draft),x,y,draft))
        if items:
            _,_,_,x,y,draft=max(items)
            rows.append((draft,s,x,y))
            seen.update({h(s),h(draft)})
            avoid.update([x,y])
    if len(rows)<16:raise ValueError(len(rows))
    return rows

def run(w,root,old,say):
    from fifteenth import Editor
    from fourteenth import Editor as Old
    examples=make(w)
    cases=[]
    for draft,orig,x,y in examples:
        for t in (draft,orig):
            cases.append(dict(input=t,expected=orig,output={'asr':t}))
    inputs={str(i):r['input'] for i,r in enumerate(cases)}
    print(len(examples),fingerprint(inputs),flush=True)
    controls,worker=sayit(Namespace(bin=w/'sayit',sayit=say,repeat=1,score_empty=True),'4B',inputs,target_lang='中文')
    assert worker['gpu']
    editors={'1.4':Old(old/'model'),'1.5':Editor(root/'model')}
    for i,r in enumerate(cases):
        for k,e in editors.items():
            value,stats=e.analyze(r['input'])
            assert not any(stats.get(q) for q in ['fallback','proposalFallback','semanticFallback'])
            r['output'][k]=value
        r['output']['4B']=controls[str(i)]['text']
    scores={k:metrics(cases,k,letters) for k in cases[0]['output']}
    for k,v in scores.items():
        v['fixed']=sum(letters(r['output'][k])==letters(r['expected']) for r in cases[::2])
    record=dict(scores=scores,worker=worker,inputs=fingerprint(inputs),pairs=len(examples),words=fingerprint([(x,y) for _,_,x,y in examples]))
    print({k:(v['fixed'],v['damage'],v['exact'],v['n']) for k,v in scores.items()})
    (root/'reserve.json').write_text(json.dumps(record,indent=2),'utf8')
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
