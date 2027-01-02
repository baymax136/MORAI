"""Use only the official training partition. See NOTICE.txt for attribution."""
from pathlib import Path
import hashlib, io, json, re, sys
from natural8 import REV

BLOCKS=[
(316735328,'3d66ba76f324e0711b779cfb01ee4e772a24a929e1d77a2063cde0506f75976f'),
(366824932,'569f84f771c3637ca8535bd35e10e62feed2c240833534711909a9c04f51e589'),
(327687102,'aa76b7ef4a74ff111fd1d2573d0b69e6b6f901df6054618d8e5658a7a394523e')]


def get(work):
    sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'lite'))
    from download import download,ThreadPoolExecutor
    with ThreadPoolExecutor(7) as pool:
        for idx,(size,h) in enumerate(BLOCKS):
            path=work/f'conversation-{idx}.parquet'
            download(path,dict(path=f'main/train-{idx:05d}-of-00003.parquet',hash=h,size=size),
                     'https://huggingface.co/datasets/CAiRE/ASCEND/resolve/'+REV+'/',pool)


if __name__=='__main__':
    get(Path(sys.argv[1]))
