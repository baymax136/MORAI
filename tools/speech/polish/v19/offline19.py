"""Optional build-time Python wheels, loaded only for offline export."""
from contextlib import contextmanager
from pathlib import Path
from zipfile import ZipFile
import hashlib,io,sys,subprocess,tempfile

HERE=Path(__file__).resolve().parent
KIT='rebuild-win311.zip'
SOURCE='MORAI-Polish-1.9-source.zip'
SHA='c0786c497a8c9481425e2f8e703e0505bd23509aec41fd3a8028fed16da797de'
LAUNCHER="""import runpy,sys
from pathlib import Path
p=Path(sys.argv[1])
runtime=sys.argv[2]
deps=sys.argv[3]
sys.path[:0]=[str(p/'v19'),str(p/'v18'),str(p/'v17text')]+[str(p/('v'+str(i))) for i in range(17,6,-1)]+[str(p),runtime]+([deps]if deps else [])
sys.argv=[str(p/'v19/shipcheck19.py')]+sys.argv[4:]
runpy.run_path(sys.argv[0],run_name='__main__')
"""


@contextmanager
def support(work,train):
    if sys.version_info[:2]!=(3,11)or sys.platform!='win32' or sys.maxsize<=2**32:
        yield ''
        return
    if (train/KIT).is_file():
        blob=(train/KIT).read_bytes()
    elif (train/SOURCE).is_file():
        with ZipFile(train/SOURCE)as reader:
            blob=reader.read('weights/'+KIT)
    else:
        # An existing development environment may provide the same three modules.
        yield ''
        return
    if hashlib.sha256(blob).hexdigest()!=SHA:
        raise ValueError('Build toolkit hash mismatch')
    # Run in a child, so that Windows releases the loaded DLLs before cleanup.
    with tempfile.TemporaryDirectory(dir=work,prefix='morai-build-')as tmp:
        with ZipFile(io.BytesIO(blob))as reader:
            for info in reader.infolist():
                if not (Path(tmp)/info.filename).resolve().is_relative_to(Path(tmp).resolve()):
                    raise ValueError('Invalid toolkit member')
                reader.extract(info,tmp)
        yield tmp


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    runtime,command,work,parent,train,*args=sys.argv[1:]
    if command not in ('verify','build'):raise ValueError('Use verify or build')
    with support(Path(work),Path(train))as deps:
        subprocess.run([sys.executable,'-B','-X','utf8','-u','-c',LAUNCHER,str(HERE.parent),
                        runtime,deps,command,work,parent,train,*args],check=True)

