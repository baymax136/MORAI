"""Maintain first-run metrics during a runtime-only regression fix. No changes to either ONNX graph."""
from pathlib import Path
import json, sys, shutil
from package import sha
from fourteenth import Editor
def update(root):
    model=root/'model'
    def load(k):return json.loads((root/(k+'.json')).read_text('utf8'))
    initial=load('initial')
    data=load('training')
    assert initial['checkpoint']==data['sha256']==sha(root/'MORAI-Polish-1.4.safetensors')
    assert all(sha(model/k)==v for k,v in data['release'].items())
    for name in ('fourteenth.py','select14.py','verify.py'):
        source=Path(__file__).with_name(name)
        shutil.copyfile(source,model/name)
        if name in data['release']:data['release'][name]=sha(source)
    data['revision']=dict(initial=initial['runtime']['fourteenth.py'],final=data['release']['fourteenth.py'],
                          weightsChanged=False,reason='Require the same single occurrence in two anchored re-decodes')
    assert Editor(model).config['checkpoint']==initial['checkpoint']
    (root/'training.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
if __name__=='__main__':update(Path(sys.argv[1]))
