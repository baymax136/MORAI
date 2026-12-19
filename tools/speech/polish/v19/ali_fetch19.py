"""Pinned OpenSLR 119. Additional Train_Ali_near audio is for evaluation only."""
import requests,time
from pathlib import Path
import sys,hashlib


HASHES={"Headset":"4c6512112f0f23bdfe535b8878c0ff140eb267b37c923b8794171edcc5d5d996","Eval":"dc47343b2474b5ebcf458927e878155f6ddeb59c85e685b3645c32a1f9578d92","Test":"42407625b774a44fe34f2f25ca99116f090bec901f5ab81196b89f683a8b7bfa"}
SETS={
    'Headset':(24530908701,'1D4CFBE6DD6B204810F7E71A0C88529A-2340','2522796480573142712'),
    'Eval':(3673718355,'FEA425CB59FEE8781CD152B32022C964-351','5690990898831359168'),
    'Test':(9555497666,'21EE833EF74F821338E9DEA468BBB9F9-912','6026635572991813033')
}
ROOT='https://speech-lab-share-data.oss-cn-shanghai.aliyuncs.com/AliMeeting/openlr/'

def archive(folder,split):
    if split=='Headset':
        return folder/'interviews'/'Train_Ali_near.tar.gz'
    return folder/(split+'_Ali.tar.gz')


def fetch(folder,split):
    size,etag,crc=SETS[split]
    path=archive(folder,split)
    path.parent.mkdir(exist_ok=True)
    work=path.with_suffix('.part')
    t0=time.monotonic()
    if not path.exists():
        count=0
        while not work.exists() or work.stat().st_size<size:
            lo=work.stat().st_size if work.exists() else 0
            end=min(size,lo+512*1024**2)-1 if split=='Headset' else size-1
            try:
                with requests.get(ROOT+path.name,headers={'Range':f'bytes={lo}-{end}','If-Match':f'"{etag}"'},
                                  stream=True,timeout=(10,50)) as reply:
                    reply.raise_for_status()
                    assert reply.headers['ETag'].strip('"')==etag
                    assert reply.headers['Content-Range']==f'bytes {lo}-{end}/{size}'
                    assert reply.headers.get('x-oss-hash-crc64ecma',crc)==crc
                    with work.open('ab') as f:
                        for piece in reply.iter_content(1024**2):
                            f.write(piece)
                            if f.tell()%(128*1024**2)==0:
                                print(split,f.tell()//1024**2,round(time.monotonic()-t0,2),flush=True)
                        assert f.tell()==end+1
            except requests.RequestException:
                count+=1
                if count>9:raise
                time.sleep(min(12,2*count))
        assert work.stat().st_size==size
        work.replace(path)
    assert path.stat().st_size==size
    code=hashlib.sha256()

    with path.open('rb') as f:
        while b:=f.read(10*1024**2):
            code.update(b)

    assert code.hexdigest()==HASHES[split],split
    print('complete',split,code.hexdigest(),flush=True)

if __name__=='__main__':
    assert __debug__
    for part in sys.argv[2:] or ('Eval','Test'):
        fetch(Path(sys.argv[1]),part)
