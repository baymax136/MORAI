"""Additional untouched speech, enriched for free-form restarts.

No recognizer, previous output or candidate outcome is available to this
selector. A cue is not a positive label. The primary follow-up panels are
scored separately. Only hashes and intervals are used for deduplication.
"""
from collections import Counter
from pathlib import Path
import re
import sys

from concurrent19 import GUARD
from field19 import data, h, letters, digest, fingerprint
from pauseclip19 import claim, finish, check
from select_original import covered, pool

PANEL='followturn19'
NUM=r'[一两二三四五六七八九十百千万零〇0-9]{1,5}'
UNIT=r'(?:个人|分钟|小时|点钟|个|年|周|月|天|次|批|届|份|层|种|张|项|块|人|名|家|号|位|倍|楼|米|元|班|辆|间|台|场|节|段|条)'
PART=r'(?:哦|额|诶|喔|呃|嗯|啊|那个|这个|就是|呢|哎|然后|哈|呀|吧)'
PATTERNS={
    'withdraw':r'口误|说错了|说反了|刚说错|我错了|重新说|应该说|我指的是|我说的不是|换个说法|纠正|不是不是|不不不|不对不对|不对是|改成|改为|算了还是|准确.{0,2}说|(?:刚才|之前).{0,7}(?:不对|不算|错了)',
    'scale':NUM+r'('+UNIT+r')'+PART+r'{0,3}(?:是|我们|大概|不到|就|差不多|不|应该|可能|有|再|是的)?'+NUM+r'(?:到'+NUM+r')?\1',
    'reopen':r'(?:我|你|他|咱|它|她)(们)?(觉得|认为|当时|如果|是要|需要|就要|这边|感觉|先去|本来|准备|这个|想要|当时|今年|决定|打算|那边)'+PART+r'{0,2}(?:我|你|他|咱|她|它)(?:们)?\2',
    'cutoff':r'([一-鿿]{2,5})(?:[一-鿿])?'+PART+r'{1,3}\1[一-鿿]{2,8}',
    'range':r'几到|一点多一点|多多少|这次这次|还有还有|这个我是|当时当天|可以呃|例如.{1,6}比如说|(?:就|是)那个.{2,6}啊那个|(?:应该|可能|大概)是.{1,6}(?:应该|可能|大概)是',
    'lexical':r'([一-鿿]{2,3})(?:.{1,5})(?:哦|呃|啊|嗯|这个|那个|就|就是|应该是|等于|或者说|也就是)[一-鿿]{1,5}\1',
}
RULES={k:re.compile(v)for k,v in PATTERNS.items()}
LIMITS=dict(zip(PATTERNS,(160,200,120,140,120,120),strict=True))


def exclude(work,parent):
    seen,files,used=covered(work,parent)
    for panel in ('followvoice19','followshort19'):
        for row in data(work,panel):
            seen.add(h(row['expected']))
            files.add(row['sha256'])
            if panel=='followvoice19':
                used[row['session']].append((row['start']-GUARD,row['stop']+GUARD))
    return seen,files,used


def candidates(work,memory):
    for r in pool(work,memory):
        if r['overlap']>.22:
            continue
        x=letters(r['expected'])
        for k,z in RULES.items():
            match=z.search(x)
            if match and len(set(match[0]))>=3:
                yield dict(r,cue=k,center=min(len(x)-match.end(),match.start()))
                break


def select(work,parent,write=True):
    memo=exclude(work,parent)
    rows=list(candidates(work,memo))
    print('candidate counts',len(rows),Counter(z['cue'] for z in rows),flush=True)
    if not rows or not write:
        return
    dest=work/PANEL
    dest.mkdir(exist_ok=True)
    count,sessions,speakers=Counter(),Counter(),Counter()
    keep=[]
    def key(v):
        return (tuple(RULES).index(v['cue']),max(0,4-v['center']),v['overlap']>.04,
                abs(v['seconds']-8),h('follow-turn-recall/'+v['code']))
    for v in sorted(rows,key=key):
        cue,session,speaker=v['cue'],v['session'],v['speaker']
        if count[cue]>=LIMITS[cue] or sessions[session]>=18 or speakers[speaker]>=7:
            continue
        z=claim(work,v,memo,dest)
        if z:
            keep.append(z)
            count[cue]+=1
            sessions[session]+=1
            speakers[speaker]+=1
    finish(dest,keep,cues=dict(count),method=digest(Path(__file__)),candidates=fingerprint(rows))
    check(work,PANEL)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Assertions required')
    select(Path(sys.argv[1]),Path(sys.argv[2]),'--dry-run' not in sys.argv)

