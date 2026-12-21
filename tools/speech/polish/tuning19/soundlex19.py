"""Correct a single misheard syllable in an otherwise unchanged audio draft.

The time-shifted full ASR reads must already be present. A word proposed
by the text model alone cannot reach this pass. Require aligned evidence
for the new pronunciation on every shifted CTC track. No insertion,
syntax change, utterance cache, new decoder or dictionary of fixes.
"""
import re

import numpy as np

from audio18 import clean,CRITICAL,NOISE
import agreement19 as vote
from lexical19 import frequency
import literalspan19
from retakecheck19 import BARRIERS
from soundcheck19 import BOUND,UNSAFE
import phase19

RESTRICT=BARRIERS+('reviewMs','manual','isolateMs','suggestion','listenFor','keepScope',
    'keepFact','keepCritical','keepProperName','keepAddress','keepArguments','keepDisputed',
    'verbatim','keepLiteral','keepPriorScope','keepDistinct','protected','multipleSpeakers')
TEXT=re.compile(r'[一-鿿，。,、！？!?]+')
ROLE=re.compile(r'省|县|路[口段]|路[名牌]|市区|路上|村|镇|学校|公司|楼盘|银行|单位名|学校名|店名|社区名|'
                r'物流|营业执照|店铺|城市名|新旧|拼写|读法|字面|主人|同事|人家叫|家人叫|姓|朋友叫|我叫|印刷|'
                r'客户|证件|招牌|外号|网名|主管|医生|主任|律师|先生|女士|老总|同学|老师|师傅|代表|'
                r'账号|号码|证人|地点|投票|住址|地址|牌照|合同|发言人|选项|事实|规定|指示|保留|名字|那位')
CHAR=re.compile(r'[叫号站市年月周点时分天日楼村镇区省路门院家大小老阿师妈爸男女姓字名哥姐弟妹钱金额转税费收付元块只对错再才'
                r'全每总太应须已让该会将能不过没还常先次真需停撤开哪多几谁也都就做更拿出发新原得改补最等好坏'
                r'是吗嘛呢吧哈这那及给和与在有提把由但跟了到着正去来从向可想曾要]')


def proposed(editor,text,heard):
    if not (isinstance(text,str) and 8<=len(text)<=96 and TEXT.fullmatch(text)
            and len(heard)==3 and heard[0]==text and all(heard)):
        return
    if (any(p.search(text) for p in (BOUND,UNSAFE,ROLE,vote.LIMIT,NOISE,vote.SENSITIVE))
            or vote.literal(text)):
        return
    x=clean(text)
    if not 7<=len(x)<=86:return
    # Both rereads must include the same immediate flanks, even when there
    # is a restart in a different part of the turn.
    joint=set(vote.deltas(x,heard[1]))&set(vote.deltas(x,heard[2]))
    if len(joint)!=1:return
    i,j,word=next(iter(joint))
    if j!=i+1 or len(word)!=1 or min(i,len(x)-j)<2:
        return
    pair=x[i]+word
    if (CHAR.search(pair) or vote.EXCLUDE.search(pair) or vote.UNCERTAIN.search(word)
            or editor.index.distance(*pair)==0 or frequency(editor,x,i)):
        return
    y=x[:i]+word+x[j:]
    loc=[m.start()for m in vote.ZH.finditer(text)]
    if (len(loc)!=len(x) or x[i-2:j+2] in y or y[i-2:j+2] in x
            or x[i-2:j+2].count(x[i])>1 or x[i-2:j+2].count(word)
            or x[i] not in editor.index.p or word not in editor.index.p
            or any(y[i-2:j+2] not in clean(z) for z in heard[1:])
            or CRITICAL.findall(x)!=CRITICAL.findall(y)
            or vote.risk(x,y,i,j,word) or vote.NAME_BEFORE.search(x[max(0,i-4):i])
            or vote.NAME_AFTER.match(x[j:j+5])):
        return
    at=loc[i]
    out=text[:at]+word+text[at+1:]
    if (frequency(editor,out,at)<6
            or literalspan19.reason(text,'',out) or literalspan19.reason(out,'',text)):
        return
    return x,y,i,out


def vote_track(track,x,y,i):
    d,p,interval=vote.witness(track,x,y,i,i+1)
    if not interval or not (d>=2. and p>=.78):
        return
    mapping=dict(track.hypotheses(y)[2])
    a=mapping[i]
    frame=track.events[a].frame
    side=getattr(track,'simultaneous',None)
    if (side is None or not len(side) or frame>=len(side)
            or not float(np.max(side[max(0,frame-1):frame+2,:2]))<.32):
        return
    # A spelling variant, including a polyphone, cannot demonstrate a
    # different syllable. Keep the draft if the previous reading fits.
    old=track.alphabet.mapping.get(x[i],())
    new=track.alphabet.mapping.get(y[i],())
    if not old or not new or set(old)&set(new):
        return
    return d,interval[0]


def candidate(editor,text,packet,track):
    if not packet or not track or not track.events:return
    v=proposed(editor,text,packet.get('heard',()))
    if not v:return
    x,y,i,out=v
    a=vote_track(track,x,y,i)
    if not a or a[0]<3:return
    scores=vote.preference(editor,x,y,i,i+1,i+1)
    if not scores:return
    prior,gain,margin,low=scores
    if (prior>=.90 and gain>=9. and margin>=7. and low>=-3.
            and editor.heard_spelling(x,y)):
        return x,y,i,out,a[1]


def review(editor,rec,text,obs,info):
    if (not obs or not info.get('review') or any(info.get(k) for k in RESTRICT)
            or not getattr(editor,'index',None)):
        return
    track=obs.get('track')
    found=candidate(editor,text,obs.get('packet'),track)
    if not found:return
    x,y,i,out,center=found
    raw=obs['pcm']
    tracks=obs.get('views')
    if not tracks:
        clips=list(phase19.audio_views(raw))
        if len(clips)!=len(phase19.PHASES):return
        tracks=[track,*editor.shifted(rec.models,clips)]
    if len(tracks)!=1+len(phase19.PHASES) or tracks[0] is not track:
        return
    for t,(rate,pad,_) in zip(tracks[1:],phase19.PHASES,strict=True):
        result=vote_track(t,x,y,i)
        if not result or abs((result[1]-pad/16)*rate-center)>240:
            return
    return out,dict(review=1,verifiedWord=1,acousticVotes=len(tracks),agreement=2,phonemeConsensus=1,
                    reviewMs=[max(0,center-250),min(len(raw)//32,center+280)])
