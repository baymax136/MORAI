"""Replay both 1.4 public speech panels. No private recording restoration."""
import sys,json
from pathlib import Path
from hashlib import sha256
from controls14 import read,fingerprint
from judge import letters
from fourteenth import Editor as Old
from fifteenth import Editor
from bench5 import metrics
from bench14 import fingerprint_text
def run(w,old,root):
    baseline=Old(old/'model')
    model=Editor(root/'model')
    seen=read(w/'real-hashes.json')
    bank=set(seen['train'])|set(seen['dev'])
    corpus={}
    for name in ('session14','read-test'):
        folder=w/name
        manifest=read(folder/'manifest.json')
        ctrl=read(w/(name+'-ctrl.json'))
        assert ctrl['fingerprint']==fingerprint(ctrl['drafts']) and ctrl['worker']['gpu']
        ids=[]
        for r in manifest:
            raw=(folder/(r['code']+'.pcm')).read_bytes()
            assert sha256(raw).hexdigest()==r['sha256']
            ids.append(r['sha256'])
        audio=fingerprint(sorted(ids))
        for s in ('large','small'):
            key=('upstream' if s=='large' else 'natural') if name=='session14' else ('large' if s=='large' else 'read')
            oldrun=read(old/(key+'.json'))
            assert audio==oldrun['audio']
            rows=[]
            overlap=0
            for i,(x,r) in enumerate(zip(ctrl['drafts'][s],manifest,strict=True)):
                if {fingerprint_text(x),fingerprint_text(r['expected'])}&bank:overlap+=1
                kw={'segments':[dict(text=x,start=0,end=(folder/(r['code']+'.pcm')).stat().st_size/32)]}
                output={'asr':x,'4B':ctrl['control'].get(s+str(i),{}).get('text','')}
                for label,m in [('1.4',baseline),('1.5',model)]:
                    output[label],stats=m.analyze(x,**kw)
                    assert not any(stats.get(k) for k in ('fallback','proposalFallback','semanticFallback','badTiming'))
                rows.append(dict(input=x,expected=r['expected'],output=output))
            result={k:metrics(rows,k,letters) for k in rows[0]['output']}
            corpus[key]=dict(audio=audio,overlap=overlap,inputs=ctrl['fingerprint'],sameDrafts=ctrl['fingerprint']==oldrun['inputs'],
                            summary=result,worker=ctrl['worker'],backend=ctrl['backend'])
            print(key,overlap,corpus[key]['sameDrafts'],{k:[q['exact'],q['edits'],q['damage']] for k,q in result.items()},flush=True)
    (root/'legacy.json').write_text(json.dumps(corpus,indent=2),'utf8')
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
