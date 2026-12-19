"""Generate the request list before any re-listening. Only initial ASR drafts and timings are read."""
import sys,json
from pathlib import Path
from controls14 import read,fingerprint
from phonetic13 import Index
from select14 import plan
from collections import Counter

def make(work,previous):
    index=Index(previous/'model'/'readings.gz')
    for name in ['session14','read-test']:
        ctrl=read(work/(name+'-ctrl.json'))
        rows=read(work/name/'asr.json')
        plans=[]
        for i,r in enumerate(rows):
            item={}
            for source,values in ctrl['drafts'].items():
                text=values[i]
                parts=[dict(r['segments'][0],text=text)]
                item[source]=plan(index,parts)
            plans.append(item)
        result=dict(hash=fingerprint(ctrl['drafts']),items=plans)
        (work/name/'plan.json').write_text(json.dumps(result),'utf8')
        print(name,len(plans),Counter(s for row in plans for s,v in row.items() if v),flush=True)
if __name__=='__main__':make(*map(Path,sys.argv[1:]))
