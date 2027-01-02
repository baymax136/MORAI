"""Optional offline build tools for Windows x64 Python 3.11, outside inference."""
from pathlib import Path
import hashlib,sys
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED

NAME='rebuild-win311.zip'
PACKAGES=('onnx-1.18.0','pyarrow-20.0.0','safetensors-0.6.2')


def members(root):
    for package in PACKAGES:
        meta=root/(package+'.dist-info')
        assert meta.is_dir()and (meta/'METADATA').is_file()
        assert list(meta.rglob('LICENSE*'))
        for f in sorted(meta.rglob('*')):
            if f.is_file()and f.name not in ('direct_url.json','REQUESTED','INSTALLER','RECORD'):
                yield f
    for key in ('onnx','pyarrow','pyarrow.libs','safetensors'):
        for f in sorted((root/key).rglob('*')):
            if (not f.is_file()or set(f.relative_to(root).parts)&{'tests','test','__pycache__','examples'} or
                    f.name.startswith('_pyarrow_cpp_tests')):
                continue
            if f.suffix in ('.py','.dll','.pyd') or 'load-order' in f.name:yield f


def pack(folder,dest):
    items={p.relative_to(folder).as_posix():p for p in members(folder)}
    assert all(not p.is_symlink() and p.resolve().is_relative_to(folder.resolve())for p in items.values())
    assert len([k for k in items if k.endswith('.dll')])>=8
    with ZipFile(dest,'x')as z:
        for name,p in sorted(items.items()):
            z.writestr(ZipInfo(name),p.read_bytes(),compress_type=ZIP_DEFLATED,compresslevel=7)
    with ZipFile(dest)as z:
        assert set(z.namelist())==set(items)
        assert all(z.read(k)==p.read_bytes()for k,p in items.items())
    print(len(items),dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest())


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    pack(Path(sys.argv[1]),Path(sys.argv[2]))

