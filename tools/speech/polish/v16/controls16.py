from argparse import Namespace
from pathlib import Path
import sys,json
from controls14 import read,fingerprint
from compare import sayit
def prepare(w,bin,say,suite):
    if suite=='text':
        data=[x['input'] for x in read(Path(__file__).with_name('challenge16.json'))]
    else:
        data=[row['truncated']['text'] for name in ('session16','read16')
              for row in read(w/name/('confirmation.json' if suite=='confirm' else 'evidence.json')) if 'truncated' in row]
    batch={str(i):q for i,q in enumerate(data) if q.strip()}
    ctrl,worker=sayit(Namespace(bin=bin,sayit=say,repeat=1,score_empty=True),'4B',batch,target_lang='中文')
    assert worker['gpu'] and set(ctrl)==set(batch)
    obj=dict(drafts=data,control=ctrl,worker=worker,fingerprint=fingerprint(data))
    (w/(suite+'-ctrl.json')).write_text(json.dumps(obj,ensure_ascii=False),'utf8')
    print(suite,len(batch),worker,flush=True)
if __name__=='__main__':prepare(*map(Path,sys.argv[1:4]),sys.argv[4])
