"""Weakly supervised ASCEND edits. Offsets and derived annotations CC BY-SA 4.0.
Use the official training partition excluding every turn of the held speakers.
"""
import json,hashlib,re
from difflib import SequenceMatcher
import numpy as np
from codec import BLANK,DELETE
from focus import clean
from fieldtalk import HELD
from cadence import measure
from judge import letters

OFFSETS=[
 '46:1,5 78:0,11 104:7,9 108:14,18 129:0,6 150:8,14 542:7,11 762:0,2 765:0,5 787:18,21 1127:21,28 1140:10,13 1907:0,6 1928:16,20 1964:0,4 2330:0,4 2362:9,13 2479:0,7 2916:0,3 3220:2,6',
 '125:1,3 256:0,4 272:22,24 317:2,4 376:0,4 377:0,2 601:0,4 729:0,2 894:1,7 1026:0,3 1107:0,2 1164:17,20 1305:1,3 1729:22,25 1748:17,20 1894:21,25 1965:8,14 1979:2,9 2052:16,19 2204:1,6 2219:3,9 2299:0,6 2386:17,20 2838:2,7 3188:2,11 3211:0,3',
 '134:2,6 153:3,6 338:10,16 545:2,6 659:0,3 752:1,4 891:29,31 978:4,9 1024:0,3 1252:2,6 1320:0,4 1397:13,17 1646:3,7 2156:4,7 2240:0,4 2313:0,3 2413:4,11 2500:1,7 2750:0,3 2837:0,3 2848:2,4 2899:0,8'
]
MARKED={str(i)+'-'+v.split(':')[0]:tuple(map(int,v.split(':')[1].split(','))) for i,l in enumerate(OFFSETS) for v in l.split()}
EMPH=re.compile('真的|非常|很多|特别|好好|很难|完全|好多|好像好像|对对|一直一直|看看|想想|哈哈|慢慢|妈妈|爸爸|明明|常常|刚刚|人人|有时候有时候|一定|太多|热闹|越来越|可以说|各种各样')
PROTECTED=re.compile('重复|原话|强调|一定要|千万|要不要|不要|一定不能|电话|名字叫|大家都说')
ONSET=re.compile('(?:[我它你他她这那就也把想然因但所可被要能从还如是]|这个|那个|如果|觉得|我们|你们|他们|会有|好像|因为|然后|所以|就是|比较|自己|关于|也是|都是|对于|觉得|其实|现在|比如|不是|这样|已经|当时|一样|好像|可能|什么|这些|里面|那些|直接|但是|就是我|就是说|一般|其他|这个是|应该|没什么|肯定|我觉得|时候|有些|认为|包括|也会|是不是|之前|主要|的话|开始|参加|每个|所以说|有点|这种|觉得|好像|感觉|有一个)')


def spans(code,x):
    if PROTECTED.search(x):
        return []
    if code in MARKED:
        a,b=MARKED[code]
        assert 0<=a<b<len(x)
        return [(a,b)]
    out=[]
    i=0
    while i<len(x)-2:
        m=re.match(r'(.{1,9}?)(?:呃+|嗯|就那个|啊|那个)?\1',x[i:])
        if m:
            s=m[1]
            n=len(s)
            j=i+len(m[0])-n
            if (not EMPH.search(m[0]) and (ONSET.fullmatch(s) or n>=3 and
                    not re.search('非常|特别|没有|一个|很多|真的|不|每|有时|很|对|多|真的',s))
                    and not re.search('告诉|问|当|机会|叫|让|喜欢',x[max(0,i-2):i])
                    and not x[j+n:].startswith(('的意思','的朋友','的原因','的同学'))):
                while x.startswith(s,j+n):
                    j+=n
                out.append((i,j))
                i=j+n
                continue
        i+=1
    for m in re.finditer('呃+',x):
        if not any(a<=m.start()<b for a,b in out) and len(x)>=m.end()+4:
            out.append(m.span())
    return sorted(out)


def align_edits(x,tagged,y):
    """Transfer deletion spans only for one-to-one matches with a surviving right anchor."""
    if x==y:
        return tagged
    matcher=SequenceMatcher(None,x,y,autojunk=False)
    if matcher.ratio()<.72:
        return None
    if not tagged:
        return [] if matcher.ratio()>.90 else None
    pairs={a+d:b+d for a,b,n in matcher.get_matching_blocks() for d in range(n)}
    out=[]
    for a,b in tagged:
        witness=min(len(x),b+2)
        p=pairs.get(a)
        if p is None or any(pairs.get(i)!=i-a+p for i in range(a,witness)):
            return None
        out.append((p,p+b-a))
    return out


def label(x,tags):
    row=clean(x)
    if ''.join(w for w,*_ in row)!=letters(x):
        return
    for l,r in tags:
        for i in range(l,r):
            row[i][2]=DELETE
    return row


def speech(work,audio):
    for idx in range(3):
        folder=work/f'live{idx}'
        read=lambda n:json.loads((folder/(n+'.json')).read_text('utf8'))
        decoded={x['code']:x for x in read('asr')} if audio else {}
        for k,r in read('pool').items():
            if r['speaker'] in HELD:
                continue
            x=r['original']
            tags=spans(k,x)
            # Avoid treating uncertain restarts as known negatives.
            if not tags and not EMPH.search(x) and re.search(r'(.{2,5})[\u4e00-鿿]{0,5}\1',x):
                continue
            category='manual' if k in MARKED else 'mined' if tags else 'retain'
            if tags or EMPH.search(x) or int(k.split('-')[1])%4==0:
                yield k,r,category,label(x,tags),None
            if k not in decoded:
                continue
            data=decoded[k]
            raw=(folder/(k+'.pcm')).read_bytes()
            assert data['sha256']==r['sha256']==hashlib.sha256(raw).hexdigest()
            y=data['segments'][0]['text']
            if not re.fullmatch('[一-鿿，。！？、； ]{4,120}',y):
                continue
            next_tags=align_edits(x,tags,letters(y))
            if next_tags is None:
                continue
            row=label(y,next_tags)
            if not row:
                continue
            gaps=measure(np.frombuffer(raw,dtype='<i2'),[t[0] for t in row],[t[1] for t in row])
            yield k,r,'decodedEdit' if next_tags else 'decodedKeep',row,gaps
