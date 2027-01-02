"""Genuine self-interruptions and lookalikes from previously unused headset intervals.

Reference is verbatim. For preview, report how often it changes. Unlike authored
tasks, these recordings have no annotation of the speaker's final preferred edit.
"""
import sys,re,hashlib
from pathlib import Path
from collections import defaultdict,Counter
from field19 import digest,load,data,h,letters,save,fingerprint
from twins19 import grid,PAIRS,HASHES
from passage19 import LONG
from integrity19 import TRAIN,CALIBRATE,CONFIRM

RULES={
    'correction':r'啊不[是对]|不是不是|不对不|不不不|我刚才|说错|改成|改为|更正|纠正|应该说|换成|是说|没有没有|我的意思|不是.{1,12}是',
    'choice':r'还是|或者|不一定|那就|是不是|那不|不能|如果.{1,14}(?:就|那)|应该是|算了|等一下|我觉得.{1,16}我觉得',
    'repeat':r'(.{2,6})\1|(?:(?:呃|嗯|然后|这个|那个).{2,12}){2}|那那|这个.{1,10}这个|就就|我我|这这|你你|是是|得得'
}
NAME='restart19'


def intervals(folder,locked):
    for far in sorted(folder.glob('far_*.TextGrid')):
        key=far.stem[len('far_'):]
        lines=grid(far)
        others=[z for line in lines.values() for z in line]
        for sp,line in sorted(lines.items()):
            if not re.fullmatch('[a-zA-Z0-9_]+',sp):
                continue
            sheet=folder/('near_'+key+'_'+sp+'.TextGrid')
            if not sheet.is_file():
                continue
            source=sheet.with_suffix('.pcm')
            samples=source.stat().st_size//2
            labels={(a,b,t) for lane in grid(sheet).values() for a,b,_,t in lane}
            for i,(start,_,_,_) in enumerate(line):
                target=''
                if start<0 or start>=samples:
                    continue
                for j,(a,b,person,text) in enumerate(line[i:i+8],i):
                    if (b-start>17*16000 or b>samples or (a,b,text) not in labels or
                            re.search(r'[<>&#%$*\[\]]|[a-zA-Z0-9]{8,}',text)):
                        break
                    if j>i and not 0<=a-line[j-1][1]<=13600:
                        break
                    target+=text
                    x=letters(target)
                    if len(x)>100:
                        break
                    if len(x)<13 or b-start<3*16000:
                        continue
                    category=next((k for k,v in RULES.items() if re.search(v,x)),None)
                    if not category:
                        continue
                    # Keep a small amount of the original leading/trailing silence.
                    before=line[i-1][1] if i else 0
                    after=line[j+1][0] if j+1<len(line) else samples
                    lo=start-min(max(0,(start-before)//2),2240)
                    hi=b+min(max(0,(after-b)//2),2400)
                    if not (0<=lo<hi<=samples) or any(lo<d and hi>c for c,d in locked[key]):
                        break
                    overlap=sum(max(0,min(b,t)-max(start,s)) for s,t,p,_ in others if person!=p)
                    if overlap*4>b-start:
                        break
                    yield dict(session=key,speaker=sp,start=lo,stop=hi,expected=target,category=category,
                               turns=j-i+1,overlap=round(overlap/(b-start),4),part=folder.name,file=source.name,
                               code=key+'-'+sp+f'@{lo}-{hi}')
                    break


def create(work):
    avoid=set()
    hashes=set()
    for root,names in ((work,TRAIN+CALIBRATE+CONFIRM),(work/'extension',['aishelltrain','conference19'])):
        for name in names:
            for t in data(root,name):
                hashes.add(t['sha256'])
                avoid.add(h(t['expected']))
    occupied=defaultdict(list)
    pool=[]
    for split in ('Eval','Test'):
        folder=work/('ali-'+split)
        source=load(folder/'manifest.json')
        assert source['source']==HASHES[split] and fingerprint(source['items'])==source['key']
        for row in source['items']:
            assert digest(folder/row['local'])==row['sha256']
        for name in (PAIRS[split][0],LONG[split]):
            for row in data(work,name):
                pad=4800+abs(row.get('shift',0))
                occupied[row['session']].append((row['start']-pad,row['stop']+pad))
        pool.extend(intervals(folder,occupied))
    print('available',Counter(z['category'] for z in pool),flush=True)
    dest=work/NAME
    dest.mkdir(exist_ok=True)
    speakers=Counter()
    counts=Counter()
    rows=[]
    for family in RULES:
        for r in sorted((z for z in pool if z['category']==family),key=lambda s:h('19'+s['code'])):
            if counts[family]>=72:
                break
            if h(r['expected']) in avoid or speakers[r['speaker']]>=8:
                continue
            a,b=r['start'],r['stop']
            if any(a<d and b>c for c,d in occupied[r['session']]):
                continue
            with (work/r['part']/r['file']).open('rb') as f:
                f.seek(a*2)
                pcm=f.read(2*(b-a))
            assert len(pcm)==2*(b-a)
            sha=hashlib.sha256(pcm).hexdigest()
            if sha in hashes:
                continue
            relative=NAME+'/'+r['code']+'.pcm'
            file=work/relative
            if file.is_file():
                assert digest(file)==sha
            else:
                file.write_bytes(pcm)
            rows.append(dict(r,audio=relative,sha256=sha,seconds=(b-a)/16000.,source='AliMeeting headset'))
            occupied[r['session']].append((a,b))
            hashes.add(sha)
            avoid.add(h(r['expected']))
            speakers[r['speaker']]+=1
            counts[family]+=1
    rows.sort(key=lambda s:s['code'])
    manifest=dest/'manifest.json'
    assert not manifest.exists() or load(manifest)==rows
    save(manifest,rows)
    print(NAME,len(rows),counts,len(speakers),round(sum(z['seconds'] for z in rows),1),fingerprint(rows))


if __name__=='__main__':
    assert __debug__
    create(Path(sys.argv[1]))
