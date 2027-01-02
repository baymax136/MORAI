"""Sensitivity of the reference worker to the target-language tag in dictation mode."""
from argparse import Namespace
from pathlib import Path
from hashlib import sha256
import json
import sys
from bench10 import ALL, rows, read, key, letters, metrics
from compare import sayit


def run(work,root,binary,model):
    args=Namespace(bin=binary,sayit=model,repeat=1,score_empty=True)
    report={}
    for name in ALL:
        sample=rows(work,name)
        inputs={str(i):r['input'] for i,r in enumerate(sample) if r['input'].strip()}
        old=read(work/(name+'-4b.json'))
        ref=read(root/(name+'.json'))
        assert ref['inputs']==old['sha']==sha256(json.dumps(inputs,ensure_ascii=False).encode()).hexdigest()
        new,worker=sayit(args,'4B',inputs,target_lang='中文')
        assert set(inputs)==set(new)==set(old['data'])
        assert worker['gpu'] and old['worker']['bytes']==worker['bytes']
        norm=letters if name in ('manual','natural') else key
        changed=[]
        for i,r in enumerate(sample):
            out=r['output']={k:panel.get(str(i),{}).get('text','') for k,panel in
                             [('英文',old['data']),('中文',new)]}
            if norm(out['英文'])!=norm(out['中文']):
                changed.append(i+1)
        panel={k:metrics(sample,k,norm) for k in ('英文','中文')}
        assert panel['英文']==ref['summary']['all']['4B']
        report[name]=dict(summary=panel,changed=changed,sha=ref['inputs'],worker=worker,
                          groups={g:metrics([r for r in sample if r['group']==g],'中文',norm)
                                  for g in ref['summary'] if g!='all'})
        print(name,len(changed),panel['英文']['exact'],panel['中文']['exact'],flush=True)
    (root/'control.json').write_text(json.dumps(report,indent=2,ensure_ascii=False),'utf8')


if __name__=='__main__':
    run(*map(Path,sys.argv[1:]))
