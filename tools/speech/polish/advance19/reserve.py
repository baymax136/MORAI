"""Original microphone recordings reserved before opening the fourth results.

No ASR or model outputs. Accept only an untouched interval of a single
recording. Other speakers may talk over it. Keep that diagnostic separate.
"""
from collections import Counter
from pathlib import Path
import re
import sys

HERE=Path(__file__).resolve().parent
sys.path.extend(str(HERE.parent / k) for k in ('quality19','review19'))
from concurrent19 import GUARD
from field19 import data, digest, h, fingerprint, letters
from pauseclip19 import claim,finish,check
from select_more import memory,pool,clue

QUALITY='811707ce6e49a62e64703365b32dfc2ad76a74cb36b7cd7258067d78e1cd95ad'
MAIN='fieldtalk19'
RESTART='switchback19'
LIMIT={'quiet':280,'overlap':1100,'restart':720}
MAX_RESTART=440
SCALE=r'[一二三四五六七八九十百零两0-9]{1,6}'
UNIT=r'分钟|公斤|点钟|小时|左右|月底|个月|块钱|个|天|周|秒|岁|组|项|米|万|点|月|号|年|元|人|块|名|公里|分|层|种|班|批'
FILLER=r'(?:呃|嗯|那个|这个|就|啊|是|哦|诶|哎|呢|再|然后|其实|就说|大概|差不多|应该是|可能|半|多)'
SIGNALS=(
    re.compile(r'(?:不对|说错|说反|说得不对|准确的?说|应该说|不应该|看错|又改|改成|改为|改到|不不不|不是不是|换成|换个说法|等一下|算了|我的意思是)'),
    re.compile(SCALE+r'('+UNIT+r')'+FILLER+r'{0,4}'+SCALE+r'(?:到'+SCALE+r')?\1'),
    re.compile(r'([他她你我咱]们?)(觉得|准备|打算|自己|今天|当时|那边|就是|还要|刚才|需要|去|负责|安排|现在|想要|先把)'
               +FILLER+r'{0,2}(?!\1)[他她你我咱]们?\2'),
    re.compile(r'([一-鿿]{2,5})[一-鿿]{1,3}'+FILLER+r'{1,3}\1[一-鿿]{1,5}'),
    re.compile(r'([一-鿿]{2,4})[一-鿿]{1,3}'+FILLER+r'{0,2}\1[一-鿿]{2,4}'),
)


def prior(w,parent):
    assert digest(w/'quality-lock.json')==QUALITY
    seen,files,times=memory(w,parent)
    for name in ('everyday19','decisions19','newspeech19'):
        for v in data(w,name):
            seen.add(h(v['expected']))
            files.add(v['sha256'])
            if name!='newspeech19':
                times[v['session']].append((v['start']-GUARD,v['stop']+GUARD))
    return seen,files,times


def select(w,parent):
    state=prior(w,parent)
    choices=list(pool(w,state))
    cues=[]
    for row in choices:
        if row['overlap']>.29:
            continue
        text=letters(row['expected'])
        for idx,rx in enumerate(SIGNALS):
            hit=rx.search(text)
            if hit and (idx<3 or len(set(hit[0]))>=4):
                cues.append(dict(row,signal=idx))
                break
        else:
            if clue(row):cues.append(dict(row,signal=len(SIGNALS)))
    print(len(choices),Counter(v['signal']for v in cues),flush=True)
    cues.sort(key=lambda v:(v['signal'],v['overlap']>.10,abs(v['seconds']-9)>3,h('cue-427'+v['code'])))
    choices.sort(key=lambda v:(v['category']=='overlap',h('voice-427'+v['code'])))
    for panel,available in ((RESTART,cues),(MAIN,choices)):
        group=Counter()
        speakers=Counter()
        sessions=Counter()
        dest=w/panel
        dest.mkdir(exist_ok=True)
        keep=[]
        diagnostic=panel==RESTART
        for z in available:
            if not diagnostic and group[z['category']]>=LIMIT.get(z['category'],0):
                continue
            if (speakers[z['speaker']]>=(7 if diagnostic else 23)
                    or sessions[z['session']]>=(13 if diagnostic else 40)):
                continue
            item=claim(w,z,state,dest)
            if not item:continue
            group[str(z['signal']) if diagnostic else z['category']]+=1
            sessions[z['session']]+=1
            speakers[z['speaker']]+=1
            keep.append(item)
            if len(keep)==(MAX_RESTART if diagnostic else sum(LIMIT.values())):break
        finish(dest,keep,method=digest(Path(__file__)),prior=QUALITY,distribution=dict(group),
               candidates=fingerprint(available),selection='reference-only',diagnostic=diagnostic)
        audit=check(w,panel)
        assert audit['total']==len(keep)==len({q['sha256'] for q in keep})


if __name__=='__main__':
    if not __debug__:raise RuntimeError('Assertions required')
    select(*map(Path,sys.argv[1:3]))
