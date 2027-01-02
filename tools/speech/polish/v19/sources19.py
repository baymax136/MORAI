"""Pinned extra *evaluation* audio and calibration material. Never training data."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import sys
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'lite'))
from download import download

# WenetSpeech, Zhang et al., ICASSP 2022.
# Use only to measure recovery and select operating points. Do not redistribute.
PACKS = {
    'meeting': ('TwinkStart/WenetSpeech','ec930f771e48837e9ec246b1e128a1662ab9ce87',
                'test_meeting-00000-of-00001.parquet',396074396,
                'f73ce473d50ea8d51b6907e2f8ef1bbcb98542dff195c141aa3da53880df3a50'),
    'net0': ('TwinkStart/WenetSpeech','ec930f771e48837e9ec246b1e128a1662ab9ce87',
             'test_net-00000-of-00002.parquet',372865649,
             '227c127e986ce6de5db44855846c9d7531611ff5732236021fd4e8df3f1be2e2'),
    'net1': ('TwinkStart/WenetSpeech','ec930f771e48837e9ec246b1e128a1662ab9ce87',
             'test_net-00001-of-00002.parquet',343168482,
             'f7d9e81d157b93e6cec09871be473845bf59352f8123ce4720cb055828866259'),
    'dev': ('lmms-lab-audio/WenetSpeech','9ebf68236d0595ac39e7ebcbf748e432b66532c1',
            'dev-00000-of-00001.parquet',299357247,
            '10e86c19de10e98c7b30ba2bf5368c7ba46f7f6dc4c88dbb55009c96c1fa27f9')
}


def fetch(work,parts):
    with ThreadPoolExecutor(6) as pool:
        for key in parts:
            repo,revision,file,size,code=PACKS[key]
            download(work/(key+'.parquet'),dict(path=file,size=size,hash=code),
                     'https://huggingface.co/datasets/'+repo+'/resolve/'+revision+'/data/',pool)


if __name__=='__main__':
    fetch(Path(sys.argv[1]),sys.argv[2:] or ('dev','meeting','net0','net1'))

