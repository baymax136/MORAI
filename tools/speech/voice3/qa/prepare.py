"""Build local benchmark manifests with the existing pinned selectors.

Provide media/{02,...,23}.parquet, meeting.parquet and dev.parquet in
a fresh D:/Temp work directory. No network, microphone or training.
"""
from pathlib import Path
import runpy
import sys
import json

POLISH=Path(__file__).resolve().parents[2]/'polish'
KEYS='16 19 17 21 14 09 08 13 23 02 07 06'.split()


def prepare(work,root):
    if not work.is_relative_to(Path('D:/Temp').resolve(strict=True)) or work==Path('D:/Temp'):
        raise ValueError('Use a private D:/Temp subfolder')
    sys.path[:0]=[str(work/'dependencies'),str(POLISH/'v17text')]+[
        str(POLISH/f'v{i}') for i in range(20,6,-1)]+[str(POLISH),str(root/'morai-polish/runtime')]
    import samples
    from field19 import digest
    from sources19 import PACKS
    old=json.loads((POLISH/'tuning19/speechio19.json').read_text('utf8'))
    origins=old['sets']|json.loads((POLISH/'v20/origins.json').read_text('utf8'))
    available={work/'media'/(key+'.parquet'):origins[key]['hash'] for key in KEYS}
    available.update({work/(k+'.parquet'):PACKS[k][-1] for k in ('meeting','dev')})
    for path,sha in available.items():
        if not path.is_file() or digest(path)!=sha:
            raise ValueError('Missing or different benchmark file '+str(path))
    for key in KEYS+['M','N','D']:
        if (work/('audio'+key)).exists():
            raise FileExistsError('Use a new private QA directory')
    def run(name):
        save=sys.argv
        try:
            sys.argv=[str(POLISH/'v20'/(name+'.py')),str(work)]
            runpy.run_path(sys.argv[0],run_name='__main__')
        finally:
            sys.argv=save
    run('meeting')
    for key in KEYS:
        samples.select(work,key)
    run('additional')


if __name__=='__main__':
    prepare(*(Path(x).resolve(strict=True) for x in sys.argv[1:3]))
