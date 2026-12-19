"""Pin the public Google Chinese BERT artifacts. No remote code."""
import sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'lite'))
from download import verify,download,ThreadPoolExecutor
REV='8f23c25b06e129b6c986331a13d8d025a92cf0ea'
SOURCES={'model.safetensors':(411553788,'3404a1ffd8da507042e8161013ba2a4fc49858b4e3f8fbf5ce5724f94883aec3'),
         'vocab.txt':(109540,'ca4f9781030019ab9b253c6dcb8c7878b6dc87a5'),
         'config.json':(624,'a521dc2845bdddbe822864290c6b928396fc5ee8')}

def fetch(work,online=False):
    with ThreadPoolExecutor(7) as pool:
        for name,(size,h) in SOURCES.items():
            path=work/name
            meta=dict(path=name,size=size,hash=h)
            if online:download(path,meta,'https://huggingface.co/google-bert/bert-base-chinese/resolve/'+REV+'/',pool)
            elif not verify(path,meta):raise ValueError('Unverified '+name)
if __name__=='__main__':fetch(Path(sys.argv[1]),True)
