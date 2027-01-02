"""Unused original microphone clips for a third examination.

Sampling has no access to ASR, previous scores, or model predictions.
Reserve a separate restart challenge. Do not combine it with the main panel.
The original PCM is cropped once with its natural boundaries.
"""
from collections import Counter
from pathlib import Path
import argparse
import re
import sys

HERE = Path(__file__).resolve().parent
sys.path.append(str(HERE.parent/'review19'))
from field19 import data, h, digest, letters, fingerprint, load
from pauseclip19 import claim, finish
from select_turn import exclude, pool, RULES as ORIGINAL
from freshintent19 import RULES
from concurrent19 import GUARD

MEETING = 'everyday19'
TURNS = 'decisions19'
LIMIT = {'restart':500, 'quiet':500, 'overlap':600}
CHALLENGE = 550
CHANGE = re.compile(
    r'([你我他她它咱])们?(?:[一-鿿]{0,4})(?:(?:呃|嗯|啊|那个|这个|然后|就是|哎)){0,3}'
    r'(?!\1)[你我他她它咱]们?(?:的|觉得|说|想|认为|在|来|看|做|去|提|问|需要|这边|自己|当时)(?:[一-鿿]{1,2})|'
    r'(?:不是|不对|说错|应该说|我的意思|准确[地点]说|不不不|不应该|改成|改为|换成|而是|还是|或者说|不对).{0,4}(?:应该|是|要|改|那个|这个|呃|嗯|啊|对)|'
    r'[两一二三四五六七八九十百千万零几\d]+(?:点|月|天|号|年|次|个|元|块|名|人|组|分|家|周|层|万|班).{0,4}[两一二三四五六七八九十百千万零几\d]+(?:点|月|天|号|年|次|个|元|块|名|人|组|分|家|周|层|万|班)')
SLIP = re.compile(r'([一-鿿]{2,4})[一-鿿]{1,4}(?:呃|哦|嗯|哎|啊|这|就是|应该|这个|那个)?\1')


def memory(work,parent):
    seen,files,times = exclude(work,parent)
    for row in data(work,'followturn19'):
        times[row['session']].append((row['start']-GUARD,row['stop']+GUARD))
        files.add(row['sha256'])
        seen.add(h(row['expected']))
    return seen,files,times


def clue(row):
    text = letters(row['expected'])
    if any(z.search(text) for z in list(ORIGINAL.values())[:3]+list(RULES.values())[:3]):
        return 'withdrawal'
    if CHANGE.search(text):
        return 'restart'
    if SLIP.search(text):
        return 'rephrase'
    if any(z.search(text) for z in [*ORIGINAL.values(),*RULES.values()]):
        return 'cue'
    return ''


def select(work,parent):
    state = memory(work,parent)
    candidates = list(pool(work,state))
    # Reserve challenge candidates on low-crosstalk intervals with explicit
    # lexical clues. Use the rest for the predefined stratified main panel.
    planned = [dict(z,cue=q) for z in candidates if z['overlap'] <= .205 and (q:=clue(z))]
    print('available',len(candidates),'challenge',Counter(r['cue'] for r in planned),flush=True)
    ordering = ('withdrawal','rephrase','restart','cue')
    planned.sort(key=lambda z:(ordering.index(z['cue']),z['seconds']<6,h('early-25/'+z['code'])))
    main = sorted(candidates, key=lambda z:(z['category']=='overlap',h('eq-93/'+z['code'])))
    previous = digest(work/'review-lock.json')
    for name, pool_rows in [(TURNS,planned),(MEETING,main)]:
        target = work/name
        target.mkdir(exist_ok=True)
        rows = []
        groups = Counter()
        sessions = Counter()
        people = Counter()
        for z in pool_rows:
            category = z['cue' if name==TURNS else 'category']
            if name==MEETING and groups[category] >= LIMIT.get(category,0):
                continue
            if people[z['speaker']] >= (8 if name==TURNS else 14) or sessions[z['session']] >= (15 if name==TURNS else 32):
                continue
            record = claim(work,z,state,target)
            if not record:
                continue
            groups[category] += 1
            sessions[z['session']] += 1
            people[z['speaker']] += 1
            rows.append(record)
            if len(rows) == (CHALLENGE if name==TURNS else sum(LIMIT.values())):
                break
        finish(target,rows,method=digest(Path(__file__)),prior=previous,distribution=dict(groups),
               candidates=fingerprint(pool_rows),selection='reference-only',diagnostic=name==TURNS)
        assert load(target/'summary.json')['total']==len(rows)
        assert len(rows)==len({row['sha256'] for row in rows})


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('parent',type=Path)
    args=p.parse_args()
    select(args.work,args.parent)
