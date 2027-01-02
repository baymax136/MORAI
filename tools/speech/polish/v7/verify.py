"""Offline smoke, safety and interface checks. Never opens private recordings."""
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np
from cadence import align,bucket,measure
from codec import split
from engine import Editor,digest,interrupted

MODEL=Path(sys.argv.pop(1)) if len(sys.argv)>1 else Path(__file__).parent


def tone(milliseconds,tail=0):
    x=np.arange(milliseconds*16)
    wave=5000*np.sin(2*np.pi*300*x/16000)
    if tail:
        wave[-tail*16:]=0
    return wave.astype('<i2').tobytes()


class Checks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.e=Editor(MODEL,4)

    def test_budget_and_hashes(self):
        cfg=self.e.config
        self.assertEqual(cfg['version'],'0.7')
        self.assertEqual(sum((MODEL/f).stat().st_size for f in cfg['sizes']),cfg['bytes'])
        self.assertTrue(200_000_000<=cfg['bytes']<=500_000_000)
        for name,sha in cfg['files'].items():
            self.assertEqual(digest(MODEL/name),sha)

    def test_no_generator_for_simple_text(self):
        with patch.object(self.e,'warm',side_effect=AssertionError('not lazy')):
            self.assertEqual(self.e.polish('天气很好。'),'天气很好。')
            self.assertEqual(self.e.polish('  '),'  ')

    def test_generates_repairs(self):
        s='我可能，我可能要，我可能要晚一会儿回去。'
        result,meta=self.e.analyze(s)
        self.assertEqual(result,'我可能要晚一会儿回去。')
        self.assertEqual(meta.get('dropped'),1)
        self.assertNotEqual(result,self.e.fast.polish(s))

    def test_lexical(self):
        text='网络信号不稳定。蓝牙链接又断开了。'
        self.assertIn('蓝牙连接',self.e.polish(text))
        self.assertIn('链接',self.e.polish('我想把购物链接复制到另一个网页上。'))

    def test_objects(self):
        s='我准备去看他，我准备去看他的孩子。'
        self.assertEqual(self.e.polish(s),s)

    def test_literal(self):
        for s in ['我说的是“嗯，我想，我想”。','运行 git status --short，网址 https://a.test',
                  'a  =  45.8','示例文件 /tmp/example.txt','JSON {"a":true}']:
            self.assertEqual(self.e.polish(s),s)

    def test_field_preservation(self):
        s='端口用 34567，重试间隔为 300 毫秒。不要执行删除或提交。'
        for w in ['34567','300','不要执行删除或提交']:
            self.assertIn(w,self.e.polish(s))

    def test_bad_timings(self):
        x='先想一想。'
        for bad in [[dict(text='先想',start=0,end=500)], [dict(text=x,start=-1,end=20)],
                    [dict(text=x,start=60,end=50)], [dict(text=x,start=0,end=float('nan'))],
                    [dict(text=x,start=0,end=3000)]]:
            out,stats=self.e.analyze(x,segments=bad,pcm=tone(1000))
            self.assertEqual(stats.get('badTiming'),1)
            self.assertEqual(out,self.e.polish(x))

    def test_token_mapping(self):
        x='先检查 GitHub，再去吃饭。'
        parts=[dict(text='先检查',start=0,end=1200),dict(text='GitHub',start=1350,end=1800),
               dict(text='再去吃饭',start=2540,end=3540)]
        g,count=align(x,parts)
        self.assertEqual(g[3:5],[150,740])
        self.assertEqual(count['boundaries'],2)
        self.assertNotEqual(bucket(0),bucket(None))

    def test_pause_estimate(self):
        w,m=split('明天出发，记得带伞。')
        wave=tone(800)+bytes(6400)+tone(800)
        gap=measure(np.frombuffer(wave,dtype='<i2'),w,m)
        self.assertEqual(gap[4],200)
        self.assertTrue(all(v is None for v in measure([0]*7000,w,m)))

    def test_clip(self):
        first='今天上午开会'
        second=first+'的时候要检查考勤。'
        parts=[dict(text=first,start=0,end=1250),dict(text=second,start=1760,end=4710)]
        raw=tone(1250)+bytes(510*32)+tone(2950)
        self.assertEqual(list(interrupted(parts,raw)),[(0,6)])
        self.assertFalse(list(interrupted(parts,tone(1250,220)+raw[1250*32:])))
        value,counts=self.e.analyze(first+'，'+second,segments=parts,pcm=raw)
        self.assertEqual(counts['joined'],1)
        self.assertEqual(value.count(first),1)

    def test_long_pause(self):
        a='我们到家了'
        b=a+'再给你电话。'
        segments=[dict(text=a,start=0,end=1420),dict(text=b,start=5500,end=8100)]
        value,stats=self.e.analyze(a+'。'+b,segments=segments)
        self.assertEqual(stats['separate'],1)
        self.assertEqual(value.count(a),2)

    def test_degraded(self):
        s='我想，我想请你帮忙。'
        with patch.object(self.e,'warm',side_effect=OSError('missing')):
            v,stats=self.e.analyze(s)
            self.assertEqual(v,self.e.fast.polish(s))
            self.assertEqual(stats['fallback'],1)

    def test_question_and_negative(self):
        s='我想知道他会不会来，他会不会来还得看天气。'
        self.assertEqual(self.e.polish(s).count('会不会来'),2)
        self.assertIn('不要',self.e.polish('请不要，不要直接删除数据。'))


if __name__=='__main__':
    unittest.main()
