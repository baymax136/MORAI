"""Recover only the 20 prior synthetic WeType observations, without audio playback."""
from pathlib import Path
from hashlib import sha256
import json
import re
import sys


def recover(work,root):
    if not work.is_relative_to(Path('D:/Temp').resolve(strict=True)) or work==Path('D:/Temp'):
        raise ValueError('Choose a private directory under D:/Temp')
    html=(root/'morai-voice-30/evaluation/index.html').read_text('utf8')
    raw=re.search(r'(?s)<script type="application/json" id="data">(.*?)</script>',html)
    if not raw:
        raise ValueError('Missing local comparison data')
    cards=json.loads(raw[1])['cards']
    observed={}
    for row in cards:
        key=row['id']
        if not re.fullmatch(r'S(?:0[1-9]|1\d|20)',key):continue
        if key in observed or sha256((work/(key+'.pcm')).read_bytes()).hexdigest()!=row['pcm']:
            raise ValueError('Cannot reuse a different sample '+key)
        if not isinstance(row['wechat'],str) or not row['wechat'].strip():
            raise ValueError('Missing observed text for '+key)
        observed[key]={'text':row['wechat'],'ms':row['wxMs']}
    if len(observed)!=20 or sum(r['ms'] is not None for r in observed.values())!=16:
        raise ValueError('Incomplete synthetic observations')
    return observed


if __name__=='__main__':
    work,root=[Path(x).resolve(strict=True) for x in sys.argv[1:3]]
    observations=recover(work,root)
    with (work/'wechat.json').open('x',encoding='utf8') as target:
        json.dump(observations,target,ensure_ascii=False,indent=2)
    print('Restored 20 synthetic observations. No new WeType run.')
