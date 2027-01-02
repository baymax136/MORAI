"""Offline compiler for a character reading map and independent word counts.
The file contains no error/correction table and no evaluation sentences.
"""
import base64,gzip,hashlib,json,math,re,sys
from collections import Counter
from pathlib import Path
from pypinyin import pinyin,Style

DICT='7197c3211ddd98962b036cdf40324d1ea2bfaa12bd028e68faa70111a88e12a8'

def compile_index(work,runtime=False):
    raw=(work/'words/jieba/dict.txt').read_bytes()
    if hashlib.sha256(raw).hexdigest()!=DICT:
        raise ValueError('Expected jieba 0.42.1')
    counts=Counter()
    mask=bytearray(1<<18)
    for row in raw.decode('utf-8-sig').splitlines():
        word,n,pos=row.split()
        if runtime and 2<=len(word)<=5 and (pos.startswith(('nr','ns','nt','nz')) or int(n)>=3):
            # Negative-only Bloom filter. A collision only blocks an edit.
            h=hashlib.blake2b(word.encode(),digest_size=16).digest()
            for offset in range(0,16,4):
                k=int.from_bytes(h[offset:offset+4],'little') & ((1<<21)-1)
                mask[k//8]|=1<<(k%8)
        if not re.fullmatch('[一-鿿]{1,5}',word) or pos.startswith(('nr','ns','nt','m','t')):
            continue
        if not runtime and pos.startswith('nz'):
            continue
        # Preserve less common legitimate spellings at runtime even if no training
        # query was synthesized for them. They do not by themselves trigger edits.
        minimum=({1:1,2:9,3:4} if runtime else {1:1,2:38,3:8})
        if int(n)>=minimum.get(len(word),4):
            counts[word]=max(counts[word],int(n))
    # Store readings separately. Never run a phrase segmenter over evaluation text.
    phones={}
    for i in range(0x4e00,0xa000):
        options=pinyin(chr(i),style=Style.NORMAL,heteronym=True,errors='ignore')
        if options:
            phones[chr(i)]=','.join(dict.fromkeys(options[0]))
    # Quantized order of magnitude; counts are not calibrated language probabilities.
    obj=dict(phones=phones,words={w:round(math.log2(n+1)) for w,n in sorted(counts.items())})
    if runtime:obj['retain']=base64.b64encode(mask).decode()
    dest=work/('runtime.gz' if runtime else 'readings.gz')
    payload=json.dumps(obj,ensure_ascii=False,separators=(',',':')).encode()
    dest.write_bytes(gzip.compress(payload,compresslevel=9,mtime=0))
    print(len(phones),len(counts),dest.stat().st_size,hashlib.sha256(dest.read_bytes()).hexdigest())
    (work/'pypinyin.LICENSE').write_bytes(next((work/'deps').glob('pypinyin-*.dist-info/licenses/LICENSE.txt')).read_bytes())

if __name__=='__main__':
    compile_index(Path(sys.argv[1]),'--runtime' in sys.argv)
