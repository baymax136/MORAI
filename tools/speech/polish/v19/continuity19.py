"""Attested word or word stem interrupted by a premature full stop.

Only for an external ASR draft. The caller cannot supply a cut location.
Keep every glyph and all other punctuation. Require one three-way
proposal, support from both adjacent sounds, local decodes and a large
contrast with the wrong mask locations. A disputed ending stays manual.
"""
import re
from statistics import median
import numpy as np

from audio18 import CRITICAL,GLYPH,NAME_BEFORE,NAME_AFTER,NOISE,clean
from attachment19 import BAD,COMMAND
from bridge19 import risk
from phase19 import PHASES,ORIGINAL,audio_views
import rejoin19 as joint


CAUTION=re.compile(
    r'签证|签收|证据|金额|资金|收费|合同|药|剂量|规定|担保|支付|表决|权限|指令|命令|同意|禁止|'
    r'许可|发票|收据|预约|投诉|名字|姓名|改为|替换|更正|原样|原句|口令|标题|专有名词|英文|'
    r'服用|医生|确认|承诺|代表|责任|保证|算了|说反|纠正|删掉|撤回|不是说要|你说的|不对|报销')
RISKY=re.compile(
    r'故意|有意|恶意|嫌疑|过错|指控|非法|违规|违法|犯罪|涉嫌|造假|作假|事故|疏忽|泄露|承认|否认|被迫|'
    r'听说|听到|据称|传闻|消息|谣言|好像|似乎|估计|证实|声明|默认|坚决|假设|声称|据悉|据传|事实|'
    r'总共|总数|合计|合共|共计|上限|下限|阈值|比例|额度|重量|当日|起始|截止|准时|提前|延后|到期|何时|'
    r'推迟|答应|收回|有效|无效|作废|撤销|重做|保留|删去|授权|同意|账号|解锁|条件|相反|批准|'
    r'地点|号码|级别|编号|位置|账户|组织|药|剂|数量|金额|期限|日期|值班|负责人|负责|客户|操作|事件|'
    r'因为|所以|然而|不仅|假如|只要|相反|具体|最好|过了|只是|有时|非常|肯定|好像|就得|应该|'
    r'另外|之前|开始|前面|后面|第一|准许|正常|错误|[多少更谁每哪男女姓名刚常每几这那或也但若已最才皆全仅未给过又得将再]')


def lexical(text,heard,index):
    proposals=list(joint.propose(text,heard,local=True))
    if len(proposals)!=1:
        return
    g=proposals[0]
    x,y,w,j=g.x,g.y,g.word,g.index
    if (g.mixed or g.caution or g.broken or not 2<=len(w)<=4 or len(y)>96 or w in x
            or min(g.left,g.right)<4 or g.left+g.right<9 or x.count(x[j-2:j+2])!=1
            or not re.fullmatch('[一-鿿]+',x)
            or CRITICAL.findall(x)!=CRITICAL.findall(y) or risk(x,y,j,j,w)
            or any(z.search(s) for s in (x,y) for z in (COMMAND,CAUTION))
            or joint.HOLD.search(w) or joint.UNCERTAIN.search(w) or RISKY.search(w)
            or any(len(t[0])>1 for t in RISKY.finditer(x[j-1]+w+x[j]))
            or NAME_BEFORE.search(x[max(0,j-6):j]) or NAME_AFTER.match(x[j:j+6])
            or re.search(r'[没未否莫无别不叫姓]|[零一二三四五六七八九十百千万]',x[j-1:j+1])
            or re.search(r'(.{1,4})\1',y[j-2:j+len(w)+2])):
        return
    pos=[t.start() for t in GLYPH.finditer(text)]
    a,b=pos[j-1]+1,pos[j]
    if (text[a:b].strip()!='。' or
            not any(g.out==text[:a]+w+mark+text[b:] for mark in ('','，','。'))):
        return
    # Dictionary entries only license a spelling, never propose one.
    # A final 儿 can be the rhotic part of the previous syllable. It
    # does not need an additional independent peak.
    words=index.words
    tail=w[1:]
    if (words.get(x[j-1]+w[0],0)>=8 and
            (tail in ('了','儿了','儿') or words.get(tail,0)>=9)):
        return g,'stem'
    if (min(g.left,g.right)>=4 and not BAD.search(w) and words.get(w,0)>=9
            and x[j-1] in '的个种项份把些套组张条部台本座双次'):
        return g,'noun'


def support(parts,g,which):
    if len(parts)!=6 or any(NOISE.search(t) for t in parts):
        return
    views=list(map(clean,parts))
    j,w,x=g.index,g.word,g.x
    def count(s,n):
        seq=x[j-n:j]+s+x[j:j+n]
        return sum(t.count(seq)==1 and t.count(s)==1 for t in views)
    joined,wide=count(w,1),count(w,2)
    if which=='noun':
        if (sum(t.count(w)==1 for t in views)==6 and wide>=3 and
                (joined>=5 or count(w,3)>=3)):
            return joined,wide
    elif w.endswith('儿了'):
        if (wide>=3 and joined+count(w.replace('儿',''),1)>=5 and
                all(x[j-1]+w[0] in s for s in views)):
            return joined,wide
    elif joined>=5 and wide>=4:
        return joined,wide
    elif w.endswith('了') and wide>=2 and joined+count(w[:-1]+'的',1)==6:
        # A disagreement between two very similar endings is audible
        # evidence but never enough to fill in the entire word.
        return 0,wide


def strong(evidence):
    if not evidence or len(evidence)!=4 or any(len(row)!=6 for row in evidence):
        return False
    a=np.asarray(evidence,dtype=float)
    wins,masked,original,offset=a
    return bool(np.isfinite(a).all() and min(wins)>10. and np.median(wins)>14.
                and min(original)>10. and max(masked)<-4. and min(wins-masked)>21.
                and min(offset)>8. and np.median(offset)>13.)


def rivals(g):
    w=g.word
    j=g.index
    words=[w,'']
    words.extend(w[:i]+w[i+1:]for i in range(len(w)))
    words.extend([w[:-1]+'的',w[:-1]+'了',w[0]+'的'+w[1:],'的'+w,w+'的','的','这个','就是'])
    return [g.x[:j]+s+g.x[j:]for s in dict.fromkeys(words)][:12]


def alignment(g,tracks,ms):
    if len(tracks)!=6:
        return
    rows=[joint.trace(t,g,phase,ms) for t,phase in zip(tracks,(ORIGINAL,*PHASES))]
    if any(not p or p['edge']!=2 or p['gain']<2.5 for p in rows):
        return
    lo,hi=(int(median(p[k] for p in rows)) for k in ('start','end'))
    delta=float(median(p['gain']for p in rows))
    if (not 180<=hi-lo<=920 or min(lo,ms-hi)<hi-lo+100 or delta<6.5
            or any(abs(p['start']-lo)>155 or abs(p['end']-hi)>170 for p in rows)):
        return
    probabilities=[]
    for t,(scale,pad,_) in zip(tracks,(ORIGINAL,*PHASES)):
        speaker=getattr(t,'simultaneous',None)
        if speaker is None:
            return
        ms_time=(np.arange(len(speaker))//13*1000+np.arange(len(speaker))%13*80-pad/16)*scale
        region=speaker[(ms_time>=lo-140)&(ms_time<=hi+140),:2]
        if not region.size or not np.isfinite(region).all() or region.max()>.35:
            return
        probabilities.append(float(region.max()))
    # Re-padding can move a single speaker posterior near threshold.
    # Require the original and at least four offsets to be well below it.
    if probabilities[0]>.12 or sum(p>.15 for p in probabilities)>1:
        return
    return lo,hi,delta


def verify(editor,rec,pcm,listener,text,heard,previous):
    proposal=lexical(text,heard,editor.index)
    if not proposal:
        return
    g,which=proposal
    track=listener(pcm) if listener is not None else editor.acoustic(rec.models,pcm)
    waves=list(audio_views(pcm))
    if len(waves)!=5:
        return
    ms=len(pcm)//32
    bounds=alignment(g,[track,*editor.shifted(rec.models,waves)],ms)
    if not bounds:
        return
    lo,hi,gain=bounds
    if previous.get('manual'):
        a,b=previous.get('reviewMs',(0,0))
        if a>lo or b<hi:
            return
    pieces=[rec.decode(c) for c in joint.crop(pcm,lo,hi)]
    votes=support(pieces,g,which)
    if not votes:
        return
    mid=(hi+lo)//2
    width=round((hi-lo)*.53)
    evidence=editor.attribution(rec.models,pcm,g.x,g.y,mid-width,mid+width,phases=True,extended=True)
    if not strong(evidence):
        return
    stats=dict(review=1,detected=1,possibleMulti=1,agreement=3,
               boundaryRead=1,multi=1,windows=previous.get('windows',0)+len(pieces),
               reviewMs=[max(0,lo-320),min(ms,hi+320)],ctcGain=round(gain,4),
               joinedPhrase=votes[0],joinedContext=votes[1],continuity=1,maskPhases=6)
    # The ending must also beat every shorter or confusable alternative
    # on all six passes. A missing counterfactual cannot authorize an edit.
    choices=rivals(g)
    scores=[editor.margin(rec.models,p,choices) for p in (pcm,*waves)] if votes[0]>=3 else []
    rhotic=g.word.endswith('儿了')
    if (not scores or any(v is None or not np.isfinite(v) for v in scores)
            or min(scores)<(.75 if rhotic else 3.) or median(scores)<(1.5 if rhotic else 5.)):
        return text,dict(stats,manual=1,accepted=0)
    return g.out,dict(stats,accepted=1,added=len(g.word),verifiedJoin=1)

