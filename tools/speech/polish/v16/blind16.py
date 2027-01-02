"""Untouched follow-up panel, excluded from all previous aggregate scores."""
from collections import Counter
from pathlib import Path
import sys,json,hashlib
from controls14 import fingerprint,read
from sixteenth import Editor as Standard, digest
from faithful16 import Editor as Faithful
from fifteenth import Editor as Prior
from bench5 import metrics
from judge import letters
from equiv16 import neutral

def run(w,old,root):
    data=read(w/'final16-ctrl.json')
    assert data['worker']['gpu'] and data['fingerprint']==fingerprint(data['drafts'])
    previous=Prior(old/'model')
    standard=Standard(root/'model',backend='cuda')
    faithful=Faithful(root/'model',backend='cuda')
    folder=w/'final16'
    records=read(folder/'manifest.json')
    assert len(records)==48
    old_pcm={r['sha256'] for group in ('read15','read16','session15','session16','reserve16','actual16')
             for r in read(w/group/'manifest.json')}
    blocked=set().union(*read(w/'aligned-hashes.json').values())
    doc=dict(worker=data['worker'],inputs=data['fingerprint'],gpu=standard.semantic.load().provider.name,
             seconds=round(sum(r['seconds'] for r in records),3),speakers=len({r['speaker'] for r in records}),
             weights=standard.config['checkpoint'],style=digest(Path(__file__).with_name('faithful16.py')),
             audio=fingerprint(sorted(r['sha256'] for r in records)))
    for src in ('small','large'):
        rows=[]
        overlap=0
        for i,(x,r) in enumerate(zip(data['drafts'][src],records,strict=True)):
            pcm=(folder/(r['code']+'.pcm')).read_bytes()
            assert r['sha256']==hashlib.sha256(pcm).hexdigest() and r['sha256'] not in old_pcm
            overlap+=int(any(hashlib.sha256(letters(t).encode()).hexdigest() in blocked for t in (x,r['expected'])))
            out={'asr':x,'4B':data['control'].get(src+str(i),{}).get('text','')}
            for label,m in [('1.5',previous),('1.6',standard),('faithful',faithful)]:
                out[label],stats=m.analyze(x,pcm=pcm,segments=[dict(text=x,start=0,end=len(pcm)/32)])
                assert not any(stats.get(k) for k in ('fallback','proposalFallback','semanticFallback','badTiming'))
            rows.append(dict(input=x,expected=r['expected'],output=out))
        doc[src]=dict(raw={k:metrics(rows,k,letters) for k in out},
                      normalized={k:metrics(rows,k,neutral) for k in out},overlap=overlap)
        print(src,{k:(v['edits'],v['damage'],v['exact']) for k,v in doc[src]['raw'].items()},overlap,flush=True)
    (root/'blind.json').write_text(json.dumps(doc,indent=2),'utf8')
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
