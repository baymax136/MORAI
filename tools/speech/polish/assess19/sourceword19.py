"""Double check a clearly audible subject after an interrupted onset.

Require two separate unprompted decoders (a phonetic head and local ASR)
and an independent time-localization head. A listening prompt alone cannot
authorize an insertion. The speech features and raw clip stay request-local.
"""
import re
import numpy as np

from audio18 import clean, LITERAL
from relisten19 import mute

NO = re.compile(
    r'谁|哪个人|我[来做去]|由[我他她你]|你们|咱们说|[不没别无未非莫否]|真的|一定|答应|当事人|'
    r'转告|引用|原文|照[录着抄]|[读写]作|他们说|她们说|你说|我说|给谁|换成|记错|说错|对话|'
    r'[说喊问]道|说明书|台词|讲的是|[合条]同|赔付|收费|买卖|定金|退款|发货|出货|清单|日期|明天|'
    r'口令|密码|收据|汇款|姓名|许可|批准|签字|表决|请示|申诉|听证|护理|病史|处罚|上诉|责任|报警|风险|开药|诊断|给药|服用|缴纳|担保|授权|代办|代理|'
    r'承认|证词|主张|做主|作主|决定|必须|决议|承诺|肯定|打算|同意|指示|委托|要求|指定|具体|指代|'
    r'紧急|救援|安全|危险|治[疗病]|诊[疗断]|医生|处方|用药|药品|病人|剂量|疾病|病例|合规|'
    r'算了|对吗|能否|要不要|是不是|如果|大概|也许|可能|还是|应该|肯定|只要|或者|自己说|转述|'
    r'领导|上级|监管|口供|代表|允许|接受|确认|隐私|投票|订单|说过|讲过|要求|告诉|我觉得你|'
    r'“|”|[？！!?:：「」『』《》、；;0-9a-zA-Z]|金额|费用|钱|[二三四五六七八九十百千万亿两零]')
INTRO = re.compile(r'(?:然后|接着|后来|还有|于是|再有|同时|当时|那时候|之后|接下来|所以|现在|最后|再就是|首先|另外|比如说)$')
VERB = re.compile(r'(?:看|找|聊|谈|做|想|说|先|去|就|有|到|还|也|把|会|一直|正在|一块|一起|讨论|分析|整理|继续|准备|考虑|希望|主要|经常|刚才|觉得|看到|参加|发现|拿|需要|遇到|可以)')
BLOCK = ('presence','overlap','keepSpeaker','incompleteCheck','speakerConflict','crossTalk','crowded',
         'hiddenSpeech','accepted','mismatch','staleAudio','spellingReview','keepTerm','pairedReview',
         'isolateMs','polarityCheck','junctionReview','gapReview','clockReview','restart','manualOverride')


def stable(t,x,word,j,p,scores):
    if word not in ('我们','咱们') or not 3<=j<len(x)-3 or not 240<=p.right-p.left<=580:
        return False
    if NO.search(t) or LITERAL.search(t) or not INTRO.search(x[:j]) or not VERB.match(x[j:]):
        return False
    if (t[p.before:p.after]!='' or word in x or not 10<=len(t)<=90
            or re.search('[你我他她它您咱谁]|(?:原来|反而|但是|转告|自己)',x[j-4:j+3])
            or re.search('(?:我们|咱们|你们|她们|他们|它们)$',x[:j])
            or x.count(x[j-3:j+3])!=1 or re.search(r'(.{2,6})\1',x[j-4:j+6])):
        return False
    if scores is None or scores.shape!=(6,6) or not np.isfinite(scores).all():
        return False
    peaks,times,heads,tails,order,gains=scores.T
    return (min(peaks)>3.6 and np.ptp(times)<=110 and np.median(peaks)>4.
            and np.min(heads)>.45 and np.median(heads)>.8 and min(tails)>.65
            and min(order)==1 and min(gains)>1. and np.median(gains)>4.6)


def confirm(editor,rec,track,pcm,text,p,other,trace,scores,info,views,tiny):
    import weakword19 as w
    if (not hasattr(rec,'mandarin') or any(trace.get(k) for k in BLOCK)
            or trace.get('listenFor') not in ('',None,p.word) or info['isolatedVotes']<5
            or info['joinedVotes']<7 or info['acousticVotes']!=6 or len(other)!=2):
        return
    x,j,word=clean(text),p.index,p.word
    if not stable(text,x,word,j,p,scores):
        return
    dst=text[:p.after]+word+text[p.after:]
    y=x[:j]+word+x[j:]
    if (clean(dst)!=y or any(g.search(t) for g in (w.SENSITIVE,w.STAKES,w.SCOPE,w.REDIRECT,w.RISK,w.TITLE)
                             for t in (text,dst))):
        return
    anchor=x[j-2:j]+word+x[j:j+2]
    frame=x[j-3:j]+word+x[j:j+3]
    # An original second pass must place the same pronoun at the same
    # punctuation boundary as the CTC path. A conflicting person is a veto.
    if (not any(clean(z).count(frame)==1 and z.count(text[p.after-3:p.after]+word+text[p.after:p.after+3])==1 for z in other)
            or sum(z.count(anchor)==1 for z in views[8:])<2
            or sum(z.count(word)==1 for z in views)<7
            or sum(z.startswith(word) and len(z)<=4 for z in tiny)<4):
        return
    for z in [*map(clean,other),*views,*tiny]:
        for alt in ('你们','他们','她们','它们','您们','我们','咱们','咱俩','我俩','两位','有人','你','我','他','她'):
            if alt!=word and (x[j-2:j]+alt+x[j:j+2] in z or z==alt):
                return
    z=track.simultaneous[max(0,p.left//80-4):p.right//80+7,:2]
    if not z.size or not np.isfinite(z).all() or z.max()>.06:
        return
    if p.left<1100 or p.right>len(pcm)//32-1100:
        return
    # Independently repeat the same crop after changing *only* the sound
    # between the two reliable anchor syllables. Require the words on the
    # unaffected sides, and absence of the subject in all masked readings.
    import retake19 as render
    a,b=p.left+50,p.right-30
    lo,hi=(a-630)*32,(b+630)*32
    live=pcm[lo:hi]
    cut=mute(pcm,a,b)[lo:hi]
    plans=(render.LOCAL,render.RELAX,render.UP)
    def decode(raw,plan):
        trace['windows']=trace.get('windows',0)+1
        sample=render.render(raw,plan)
        return clean(rec.mandarin(sample)) if sample else ''
    positives=[decode(live,z) for z in plans]
    if not all(r.count(anchor)==1 for r in positives):
        return
    cuts=[decode(cut,z) for z in plans]
    if (any(not s or word in s or x[j-2:j] not in s for s in cuts)
            or not any(x[j-2:j]+x[j:j+2] in s for s in cuts)):
        return
    # Check the difference against both a directly muted word and masks
    # displaced by almost its duration. A context-only guess must fail.
    pad=min(70,max(15,(p.right-p.left)//9))
    proof=editor.attribution(rec.models,pcm,x,y,p.left+pad,p.right-pad,phases=True)
    if proof is None or len(proof)!=4 or any(len(v)!=6 for v in proof):
        return
    win,masked,absolute,offset=np.asarray(proof,dtype=float)
    if not (np.isfinite(proof).all() and win[0]>2.25 and np.count_nonzero(win>0)>=4
            and min(win)>-8. and np.max(masked)<-14. and min(win-masked)>11.
            and min(offset)>11. and min(absolute-masked)>11.):
        return
    options=list(dict.fromkeys((word,'',word[0],word[1],'呃','嗯','我们','你们','他们','咱们','那个','这个')))
    margin=editor.margin(rec.models,pcm,[x[:j]+z+x[j:]for z in options])
    if margin is None or not np.isfinite(margin) or margin<=3.:
        return
    return dst,dict(accepted=1,review=1,detected=1,possibleMulti=1,multi=1,
                    added=2,acousticRecovery=1,sourceWord=1,weakWord=1,
                    position=j,isolatedVotes=info['isolatedVotes'],joinedVotes=info['joinedVotes'],
                    acousticVotes=6,matchingCrops=len(positives),maskedCrops=len(cuts),
                    spokenMargin=round(margin,3),reviewMs=[p.left,p.right])

