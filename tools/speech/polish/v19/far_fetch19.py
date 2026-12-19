"""Raw AISHELL-4 training or evaluation sessions. See OpenSLR 111, Fu et al. Interspeech 2021."""
import sys
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from field19 import load
from sources19 import download


def fetch(work,practice=False):
    name='practice19' if practice else 'far19'
    spec=load(Path(__file__).with_name(name+'.json'))
    root=work/name
    root.mkdir(exist_ok=True)
    prefix='https://huggingface.co/datasets/AISHELL/AISHELL-4/resolve/'+spec['revision']+'/'
    with ThreadPoolExecutor(7) as pool,ThreadPoolExecutor(3) as tasks:
        def get(file):
            download(root/Path(file['path']).name,file,prefix,pool)
        for ext in ('.TextGrid','.flac'):
            list(tasks.map(get,(f for f in spec['files'] if f['path'].endswith(ext))))


if __name__=='__main__':
    fetch(Path(sys.argv[1]),sys.argv[2:]==['--train'])
