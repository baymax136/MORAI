"""Select without reading final test reports or personal audio. Materialize a new release."""
import argparse
from pathlib import Path
from shutil import copyfile
import json
from engine import digest

HERE=Path(__file__).resolve().parent
SOURCE=['twelfth.py','context12.py','prompt12.py','lexicon12.py']
COMMON=['eleventh.py','roles11.py','revision11.py','tenth.py','restart.py','changes.py','bridge10.mjs','ninth.py','decision.py','seams.py','acoustic.py','bridge9.mjs','codec.py','polish.py','writing.py','utterance.py','quantities.py','clause_policy.py','engine.py','cadence.py','eighth.py','stitch.py','turns.py','bridge.mjs']


def read(path):
    return json.loads(path.read_text('utf8'))


def rank(dev,stress):
    # Constraint order: avoid collateral edits, protect prior correct items,
    # then maximize held-out development accuracy, prefer the final prompt format on ties.
    s=stress['suites']
    c=list(dev['suites'].values())
    return [-sum(r['n']-r['preserved'] for r in s.values()),
            -sum(r['n']-r['exact'] for k,r in s.items() if k!='mixed'),
            -sum(r['damage'] for r in c)-dev['dev']['damage'],-sum(r['regression'] for r in c),
            sum(r['exact'] for r in c)+dev['dev']['exact'],
            -dev['dev']['edits']-sum(r['edits'] for r in c),s['mixed']['exact']]


def create(work,parent,root):
    data={}
    choices={}
    for k in ('language','audio','context','focus','lexical'):
        trace=data[k]=read(work/(k+'.json'))
        assert len(trace['trace'])==trace['epochs']+1
        assert trace['sha256']==digest(work/(k+'.safetensors'))
        if k not in ('focus','lexical'):
            continue
        dev=read(work/('choose-'+k+'.json'))
        stress=read(work/('stress-'+k+'.json'))
        assert dev['checkpoint']==trace['sha256']==digest(work/(k+'.safetensors'))
        assert all(dev['source'][n]==digest(HERE/n) for n in SOURCE if n.endswith('.py'))
        assert 'OK' in (work/('verify-'+k+'.log')).read_text('utf8')
        choices[k]=dict(regression=dev,safety=stress,rank=rank(dev,stress))
    assert data['audio']['parent']==data['language']['sha256']
    assert data['context']['parent']==data['audio']['sha256']
    assert data['focus']['parent']==data['context']['sha256']
    assert data['lexical']['parent']==data['focus']['sha256']
    key=max(choices,key=lambda k:(choices[k]['rank'],k=='lexical'))
    source=work/key
    dst=root/'model'
    root.mkdir(exist_ok=True)
    dst.mkdir(exist_ok=True)
    cfg=read(source/'generator.json')
    assert cfg['checkpoint']==data[key]['sha256'] and cfg['version']=='1.2'
    assert sum((source/n).stat().st_size for n in cfg['sizes'])==read(parent/'model/generator.json')['bytes']
    for file in list(cfg['files'])+['generator.json']+COMMON:
        if file in COMMON:
            assert digest(parent/'model'/file)==digest(source/file)
        copyfile(source/file,dst/file)
    for file in SOURCE:
        copyfile(HERE/file,dst/file)
    for file in ('LICENSE-Apache-2.0.txt','LICENSE-MIT.txt'):
        copyfile(parent/'model'/file,dst/file)
    copyfile(work/(key+'.safetensors'),root/'MORAI-Polish-1.2.safetensors')
    data.update(selected=key,choices=choices,release={n:digest(dst/n) for n in [
        *cfg['files'],'generator.json',*COMMON,*SOURCE]})
    (root/'training.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
    print(key,cfg['bytes'],{k:r['rank'] for k,r in choices.items()},flush=True)


if __name__=='__main__':
    p=argparse.ArgumentParser()
    for name in ('work','parent','root'):
        p.add_argument(name,type=Path)
    a=p.parse_args()
    create(a.work,a.parent,a.root)
