"""Compare text-only editing of ASR on independent TTS readings of the matched pairs."""
from controls14 import read, fingerprint
from bench14 import metrics, key, digest, Editor, Baseline, fingerprint_text
from compare import sayit
from argparse import Namespace
from pathlib import Path
from hashlib import sha256
import sys,json

def run(work,old,root,binpath,say):
    folder=work/'spoken14'
    items=read(Path(__file__).with_name('challenge14.json'))[:80]
    samples=read(folder/'asr.json')
    assert len(samples)==len(items)==80
    text={str(i):r['segments'][0]['text'] for i,r in enumerate(samples)}
    answers,worker=sayit(Namespace(bin=binpath,sayit=say,repeat=1,score_empty=True),'4B',
        {i:s for i,s in text.items() if s.strip()},target_lang='中文')
    assert worker['gpu']
    bank=set()
    for stage in ('meaning','paired'):
        for part in read(work/(stage+'-hashes.json')).values():bank.update(part)
    overlap=0
    engines={'1.3':Baseline(old/'model'),'1.4':Editor(root/'model')}
    for i,(sample,r) in enumerate(zip(samples,items,strict=True)):
        assert sha256(r['expected'].encode()).hexdigest()==sample['key']
        assert digest(folder/(str(i)+'.pcm'))==sample['sha256']
        r['input']=x=text[str(i)]
        overlap+=int(bool({fingerprint_text(x),fingerprint_text(r['expected'])}&bank))
        r['output']={'asr':x,'4B':answers.get(str(i),{}).get('text','')}
        for label,engine in engines.items():
            value,stats=engine.analyze(x)
            assert not stats.get('fallback') and not stats.get('proposalFallback')
            r['output'][label]=value
        r['exact']={k:key(v)==key(r['expected']) for k,v in r['output'].items()}
        r['id']=i+1
    totals={}
    for group in ['all']+sorted({r['group'] for r in items}):
        members=[r for r in items if group=='all' or r['group']==group]
        totals[group]={k:metrics(members,k,key) for k in items[0]['output']}
    result=dict(model=engines['1.4'].config['checkpoint'],engine=digest(Path(__file__).with_name('fourteenth.py')),
                worker=worker,summary=totals,rows=items,overlap=overlap,inputHash=fingerprint(text),
                seconds=sum(r['bytes'] for r in samples)/32000)
    (root/'spoken.json').write_text(json.dumps(result,ensure_ascii=False,indent=2),'utf8')
    print({k:q['exact'] for k,q in totals['all'].items()},overlap,flush=True)

if __name__=='__main__':run(*map(Path,sys.argv[1:]))
