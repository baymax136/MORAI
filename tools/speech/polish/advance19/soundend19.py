"""Check a fading sentence ending and weak, unaligned clause boundaries.

Never complete a suffix from text. Both original alternate decodes must
already contain it. New checks are conditional on an existing review
supported by the phase-specific acoustic likelihoods.
"""
import re
import numpy as np
import phase19
import retake19 as v
from audio18 import clean
from relisten19 import mute
from retakecheck19 import BARRIERS,NOISE,LITERAL

# A final noun modified by the preceding phrase. Do not complete a
# predicate, name, request, value, modal or polarity at a cut recording.
HEAD=re.compile('问题|事情|事宜|内容|信息|情况|方案|方法|思路|方式|原因|项目|工作|话题|要求|细节|流程|意见|建议|变化|计划|事项|安排|关系|环节|因素|形式|标准|经验|情况|效果|过程|措施|资料')
TOPIC=re.compile(r'(?:说|看|谈|聊|讲|讨论|介绍|研究|分析|考虑|了解|说明|分享|讲讲|说说|看看|处理|总结|解答)'
                 r'(?:一[下点]|一下儿|下|个|一说|一看|一聊)?(?:这个|那个|这次的|相关的|有关的|这方面的|这项|这类|这种)'
                 r'(?P<topic>[一-鿿]{2,7})$')
HARD=re.compile(r'不|没|并非|无|未|吗|哪|什么|多少|怎么|有没有|谁|别|可能|好像|不能|准许|必须|禁止|应该|请勿|务必|不许|口令|密码|保密|'
                r'地址|人名|公司名|编号|代码|账户|药量|病人|病情|诊断|签字|生产事故|抢救|安全性|结论|实验结果|事实|'
                r'指令|报警|救援|转账|汇款|费用|支付|钱|资金|协议|条款|合同|原话|照录|逐字|转述|他[们]?说|她[们]?说|'
                r'[二三四五六七八九十百千万两零0-9a-zA-Z？?！!：“”《》、/()（）]')
END_BLOCK=re.compile(r'已经|是否|确认|确定|务必|绝对|完全|肯定|保证|就是|真的|好|太|更|都|要|会|了|着|[你我他她谁有的是在就能可给需把很才和还]')
SPEAKER=('speakerConflict','crossTalk','crowded','pairedReview','keepHistory','keepCritical',
         'keepOriginalSpan','keepEvidence','keepSpoken','keepContrast','disputedJoin','unfinished','timeMarked')
WHOLE=(v.LOCAL,v.RELAX,v.UP,v.BASS,v.DOWN,v.SHORT)
END_LOCAL=((890,v.HIGH),(690,v.MILD),(740,v.RELAX),(1040,v.DOWN))


def initial(text,state,info):
    if (not state or not all(info.get(k) for k in ('phaseReview','phaseClaim','attribution','fading','manual'))
            or any(info.get(k) for k in BARRIERS+SPEAKER)
            or any(val and 'fallback' in k.lower() for k,val in info.items())
            or not isinstance(text,str) or not 7<=len(text)<=56 or not re.fullmatch('[一-鿿，, 。]+',text)
            or any(pattern.search(text) for pattern in (HARD,NOISE,LITERAL))):
        return
    if (info.get('agreement')!=2 or info.get('phaseConfirm',0)<4 or info.get('phaseAnchored',0)<5
            or info.get('coreHits',0)<2 or info.get('focused',0)<2 or info.get('nearSequence',0)<2
            or info.get('maskedDrop',0.)<12 or info.get('languageScore',0.)<1.25):
        return
    track=state.get('track')
    pcm=state.get('pcm')
    packet=state.get('packet')
    if (track is None or getattr(track,'simultaneous',None) is None or not pcm or
            not 1450<=len(pcm)//32<=11900 or packet is None):
        return
    from audio19 import validate_packet
    if not validate_packet(packet,pcm) or packet['heard'][0]!=text:return
    x=clean(text)
    m=TOPIC.search(x)
    if not m or END_BLOCK.search(m['topic']) or '。' in text.rstrip('。 '):return
    zone=phase19.fading(track,text,pcm)
    if not zone:return
    offer=phase19.fade_claim(text,packet['heard'][1:],zone)
    if not offer or not HEAD.fullmatch(offer.word):return
    if re.search('^(?:安全|健康|可靠|准确|正常|有效|合格|可行)$',m['topic']) and not re.search(
            r'(?:讲|说|谈|聊|讨论|介绍|分析|研究|处理|说明|了解|考虑|总结|分享)(?:一[下点]|一下儿|下|一说|一聊)?(?:这个|那个|这种|这项|这方面的)[一-鿿]+$',x):
        return
    left,right,n=zone
    if not (1<=n<=2 and 780<=right-left<=2140 and left>=650 and
            260<=right-offer.start<=990 and info.get('reviewMs')==[max(0,offer.start-145),right]):return
    # Require single-speaker evidence and an actual low energy syllable
    # span. Reject unbounded noise, a silent ending and a cut final frame.
    status=track.simultaneous[max(0,left//80-2):,:2]
    if not len(status) or not np.all(np.isfinite(status)) or float(status.max())>.055:return
    signal=np.frombuffer(pcm,'<i2').astype('f')
    rms=np.sqrt((signal[:len(signal)//320*320].reshape(-1,320)**2).mean(axis=1))
    base=np.quantile(rms,.88)
    energy=rms[offer.start//20:]/max(1.,base)
    if base<25 or len(energy)<10 or (energy>.12).mean()<.24 or np.max(energy)<.23:return
    return zone,offer


def listen(rec,pcm,zone,offer):
    """Repeat both full and cropped probes without providing a target."""
    start,end,_=zone
    x=clean(offer.proposed)
    word=offer.word
    context=x[-(len(word)+3):]
    def hear(raw,plan):
        part=v.render(raw,plan)
        return clean(rec.mandarin(part)) if part else ''
    found=[]
    for plan in WHOLE:
        if hear(pcm,plan)==x:found.append(plan)
    if len(found)<4 or len({p[2] for p in found})<2:return
    local=[]
    for margin,plan in END_LOCAL:
        a=start-margin
        if a<80:continue
        if hear(pcm[a*32:],plan).endswith(context):local.append((a,plan))
        if len(local)>=2:break
    if len(local)<2 or len({i for i,_ in local})<2:return
    # A same-length deletion from the preceding phrase should preserve
    # the suffix more often than deleting the suffix itself.
    lo,hi=offer.start-35,end-15
    length=hi-lo
    # Use two preceding placements before the target. Leave space
    # for the transition into the last pair of syllables.
    gap=max(240,min(480,round(length*.44)))
    shift=length*2//3
    if lo<length+shift+gap+80 or length<220:return
    masked=mute(pcm,lo,hi)
    earlier=lo-gap
    tests=[mute(pcm,earlier-length,earlier),mute(pcm,earlier-length-shift,earlier-shift)]
    votes=[0,0]
    negative=0
    plans=0
    for j,plan in enumerate(found[:4]):
        cut=hear(masked,plan)
        if not cut or word in cut:return
        if cut==x[:-len(word)]:negative+=1
        matched=False
        for at,ctrl in enumerate(tests):
            if hear(ctrl,plan).endswith(x[-len(word)-2:]):
                votes[at]+=1
                matched=True
        plans+=int(matched)
        if j>=2 and min(votes)>=1 and plans>=2 and negative>=2 and sum(votes)>=3:break
    if min(votes)>=1 and plans>=2 and negative>=2 and sum(votes)>=3:
        return dict(endWhole=len(found),endLocal=len(local),endMutes=j+1,
                    endControl=sum(votes),endPlans=plans,endExactCut=negative)


def review(rec,text,state,info):
    if not hasattr(rec,'mandarin'):return
    candidate=initial(text,state,info)
    if not candidate:return
    zone,offer=candidate
    checks=listen(rec,state['pcm'],zone,offer)
    if not checks:return
    out={k:v for k,v in info.items() if k not in ('manual','phaseReview','listenFor','suggestion','excerpt')}
    out.update(checks,accepted=1,detected=1,possibleMulti=1,voiceCheck=1,endingVerified=1,
               acousticRecovery=1,added=len(offer.word),tail=1)
    return offer.proposed,out

