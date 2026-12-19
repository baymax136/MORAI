"""Preserve the initial comparison and record the post-selection arbitration change."""
import sys,json,shutil
from pathlib import Path
from engine import digest

def patch(root):
    def data(name):
        return json.loads((root/(name+'.json')).read_text('utf8'))
    source=Path(__file__).resolve().parent
    model=root/'model'
    baseline=root/'initial.json'
    if baseline.exists():
        raise RuntimeError('Initial audit already saved')
    info=data('training')
    assert all(digest(model/k)==v for k,v in info['release'].items())
    previous=info['release']['thirteenth.py']
    def stats(name):
        d=data(name)
        return {k:v for k,v in d.items() if k in ('summary','trace','model','engine','inputs')}
    initial=dict(model=info['sha256'],engine=previous,personal=data('comparison'),
                 panels={s:stats(s) for s in ['text','voice','pairs','manual','natural','controlled','upstream']})
    baseline.write_text(json.dumps(initial,ensure_ascii=False,indent=2),'utf8')
    for f in ['thirteenth.py','verify.py']:
        shutil.copyfile(source/f,model/f)
    info['release']['thirteenth.py']=digest(model/'thirteenth.py')
    info['arbitration']=dict(before=previous,after=info['release']['thirteenth.py'],
        changedWeights=False,reason='Preserve edits already made inside a segment and reject ambiguous placement')
    (root/'training.json').write_text(json.dumps(info,ensure_ascii=False,indent=2),'utf8')
    print(info['arbitration'])

if __name__=='__main__':
    patch(Path(sys.argv[1]))
