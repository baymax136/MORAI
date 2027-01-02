"""Contract and adversarial tests for the 1.9 inference-only changes.

Waveform probes here test a deterministic signal transform and the refusal
path only. They are never reported as speech recognition examples.
"""
from collections import Counter
import argparse
import itertools
from pathlib import Path
import sys

import numpy as np

from field19 import fingerprint, save
from bench19 import runtime


def wave_checks():
    from retake19 import stretch,render,lift,rate,FRAMES
    from retakecheck19 import proof,Zone,review
    from voicealert19 import check
    from audio18 import MAX_PCM
    n=64000
    x=np.arange(n)/16000.
    signal=(np.sin(2*np.pi*175*x)*12000.).astype('<i2')
    q=signal.tobytes()
    for ratio in (.68,.78,.89,1.1):
        changed=stretch(q,ratio)
        assert changed==stretch(q,ratio) and len(changed)==2*int(n/ratio)
        a=np.frombuffer(changed,'<i2')
        pitch=((a[1:]>=0)&(a[:-1]<0)).sum()*16000/len(a)
        assert abs(pitch-175)<6,(ratio,pitch)
    assert rate(q)==q and stretch(q,1.)==q
    assert not any(lift(bytes(32000),.8))
    assert stretch(bytes(MAX_PCM),.78) is None
    assert rate(bytes(MAX_PCM),1.,200,80) is None
    for group in FRAMES.values():
        for mode in group:
            altered=render(q,mode)
            assert 0<len(altered)<=MAX_PCM and len(altered)%2==0
    class Unconditional:
        calls=0
        def mandarin(self,raw):
            self.calls+=1
            return '您好，天气真不错。'
    net=Unconditional()
    area=Zone('start',0,0,0,650,1.,(),0.,(.7,1.,1.),4000)
    # Even perfect agreement must fail when the same string is generated
    # on both the intact signal and a version missing the disputed audio.
    assert not proof(net,q,'天气真不错',area,'您好') and net.calls>=3
    before=net.calls
    for tag in ('protected','manual','accepted','overlap','hiddenSpeech','incompleteCheck',
                'important','presence','keepTerm','staleAudio','keepRecord','spellingReview'):
        state=dict(pcm=q,track=object())
        assert review(net,'天气真不错。',state,{tag:1}) is None
        assert check(net,'天气真不错。',state,{tag:1}) is None
    assert net.calls==before


def challenges():
    # A common head does not prove that the first item is obsolete.
    for prefix,stem,pair,join in itertools.product(
            ('我要','麻烦帮我准备','听清楚了，','有两样东西，'),
            ('这个','那个','一份','一套','小型的'),
            ('文件|照片','打印纸|复写纸','灯罩|灯泡','报价|预算','蓝帽|红帽','笔记|报告'),
            ('，呃，','，嗯，','、','，还有')):
        a,b=pair.split('|')
        yield 'list',prefix+stem+a+join+stem+b+'，两样都留着。'
    for head,phase,value in itertools.product(
            ('原话是','请逐字记录，','这句不要改，','按原样写，','他说，','要保留改口过程，','不要删掉前一段，'),
            ('我今天不去了，哦不，我今天还是去吧。','我要白色的杯子，不是，是黄色的。','先把左边三个位置留着，方向说反了，右边三个。',
             '调高一点，不对，还是调低一点。','我带他去商店，不，不是我带，是我姐带他去。'),
            ('','这是两个人说的。','两个版本都保留。')):
        yield 'record',head+phase+value
    for noun,prefix,unit in itertools.product(('笔记','课件','材料','信件','申请'),
             ('分别给','先给','两次要给','可以任选，','先后要给'),('一份','三份','两套')):
        yield 'quantity',prefix+unit+noun+'，呃，'+unit+noun+'给另外一组。'
    for lead,unit,last in itertools.product(
            ('这是两笔不同的报价，','老师让大家朗读，','分开记录，','财务正在核对收据，'),
            ('四十元','五十块','三点','六十三块','八点'),('九','半','二毛','三分')):
        yield 'measure',lead+unit+unit+last+'。'
    for noun,second in (('音频转换器','音频设备'),('旧物交换会','旧物市场'),('大型运动场','大型广场'),
                        ('美术交流展览馆','美术馆'),('纯棉运动上衣','纯棉上衣'),('空气质量报告','空气报告')):
        for leading,trailing in itertools.product(('这个是','楼上有','昨天看到'),('是另一个。','用的是简称。','也不错。','是另一回事。')):
            yield 'abbreviation',leading+noun+'。'+second+trailing
    for p,q in (('李芸','李云'),('李宁','黎宁'),('朱红','朱虹'),('田静','田婧'),('何平','和平'),('吴铭','吴明')):
        for a,b in itertools.product(('下午到','已经走了','负责发言','在外面'),('去取件','另有安排','坐地铁','开车走')):
            yield 'surname',p+a+'。'+q+b+'。'


def run(a):
    if not __debug__:raise RuntimeError('Assertions required')
    sys.path[:0]=[str(a.root),str(a.root/'model')]
    import torch
    import polish19
    import argument19
    from phonetic13 import clean
    assert Path(argument19.__file__).resolve().is_relative_to(a.root.resolve())
    torch.set_num_threads(3)
    wave_checks()
    editor=polish19.Editor(a.root/'model',backend=a.device,threads=3)
    editor.warm()
    editor.semantic.load()
    stats=Counter()
    failed=[]
    rows=list(challenges())
    for i,(group,s) in enumerate(rows):
        if group in ('abbreviation','surname'):
            y,audit=editor.analyze(s)
        else:
            y,audit=polish19.revise(editor,s)
        stats[group]+=1
        if clean(y)!=clean(s) or any(v and 'fallback' in k.lower() for k,v in audit.items()):
            failed.append((i,group,s,y))
            if len(failed)<=6:print('change',i,group,s,y,flush=True)
        if i and i%200==0:print('checked',i,flush=True)
    report=dict(runtime=runtime(a.root),checks=dict(stats),total=len(rows),inputs=fingerprint(rows),
                failed=len(failed),changes=failed,signal=True,backend=editor.semantic.provider.device)
    save(a.out,report)
    print('summary',len(rows),len(failed),dict(stats),flush=True)
    if a.require and failed:raise SystemExit(2)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('root',type=Path)
    p.add_argument('out',type=Path)
    p.add_argument('--require',action='store_true')
    p.add_argument('--device',choices=('cuda','cpu'),default='cuda')
    run(p.parse_args())
