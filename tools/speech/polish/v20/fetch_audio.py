"""Use only source revisions and digests pinned by the last evaluation."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import json,sys
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE.parent.parent/'lite'))
from download import download
p=json.loads((HERE.parent/'tuning19/speechio19.json').read_text('utf8'))
p['sets'].update(json.loads((HERE/'origins.json').read_text('utf8')))
w=Path(sys.argv[1])
root=w/'media'
root.mkdir(exist_ok=True)
prefix='https://huggingface.co/datasets/yuekai/speechio_test/resolve/'+p['rev']+'/'
with ThreadPoolExecutor(6) as pool:
 for k in sys.argv[2:]:
    try:download(root/(k+'.parquet'),p['sets'][k],prefix,pool)
    except Exception as e:print(k,type(e).__name__,str(e)[:80],flush=True)
