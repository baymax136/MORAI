"""Prepare real-time loopback data for the app's QA build. No playback or network."""
from pathlib import Path
import sys, json, hashlib

HERE = Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent))
from speech import read_pcm


def samples(work, original):
    name='independent' if '--independent' in sys.argv else 'holdout' if '--holdout' in sys.argv else 'scenarios'
    cases=json.loads((HERE/(name+'.json')).read_text('utf8'))
    sources=([('R01',original)] if name=='scenarios' else [])+[(c['id'],work/'synthetic'/(c['id']+'.wav')) for c in cases]
    out=[]
    for case_id,path in sources:
        pcm=read_pcm(path)
        (work/(case_id+'.pcm')).write_bytes(pcm)
        out.append(dict(id=case_id,sha256=hashlib.sha256(pcm).hexdigest(),
                        wav=hashlib.sha256(path.read_bytes()).hexdigest(),ms=len(pcm)//32))
    (work/(name+'.json' if name!='scenarios' else 'inputs.json')).write_text(json.dumps(out,indent=2),'utf8')
    print(len(out),'inputs,',sum(x['ms'] for x in out),'ms')


if __name__=='__main__':
    work=Path(sys.argv[1]).resolve(strict=True)
    if not work.is_relative_to(Path('D:/Temp').resolve(strict=True)):
        raise SystemExit('Use a private scratch directory on drive D.')
    samples(work,Path(sys.argv[3]))
