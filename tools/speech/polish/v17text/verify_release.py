"""Run against the installed tree or extracted archive without any network access."""
import hashlib
import json
from pathlib import Path
import sys
import unittest

HERE=Path(__file__).resolve().parent
MODEL=HERE/'model' if (HERE/'model'/'generator.json').exists() else HERE
sys.path[:0]=[str(HERE),str(MODEL)]
from release17 import Editor,revise,resolve


class Release(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.editor=Editor(MODEL,threads=4,backend='cpu')
        cls.editor.warm()

    def test_size(self):
        cfg=json.loads((MODEL/'generator.json').read_text('utf8'))
        self.assertEqual(cfg['variant'],'1.7-text')
        self.assertEqual(sum((MODEL/p).stat().st_size for p in cfg['sizes']),244927404)
        for key,code in cfg['files'].items():
            with (MODEL/key).open('rb') as f:
                self.assertEqual(hashlib.file_digest(f,'sha256').hexdigest(),code)

    def test_dictation(self):
        for x,y in [('她正在用显察细胞。','她正在用显微镜观察细胞。'),
                    ('那台全机一直没有排水。','那台全自动洗衣机一直没有排水。'),
                    ('窗前那棵银杏树又长出新牙了。','窗前那棵银杏树又长出新芽了。')]:
            with self.subTest(x=x):
                value,stats=self.editor.analyze(x)
                self.assertEqual(value,y)
                self.assertFalse(any(v for k,v in stats.items() if k.lower().endswith('fallback')))
                self.assertIsNone(self.editor.semantic.local.saved)
                self.assertEqual(self.editor.semantic.provider.device,'cpu')

    def test_same_turn(self):
        x='合作社平时用农业气象灾害预警平台查天气，农业平台昨天发了暴雨提醒。'
        y=x.replace('农业平台','农业气象灾害预警平台')
        self.assertEqual(self.editor.analyze(x)[0],y)

    def test_literals(self):
        for x in ('原文照抄“说错了”，别改。','验证码是 629451，请不要改。','我在，我在等，我在等他回复。'):
            self.assertEqual(self.editor.analyze(x)[0],x)

    def test_explicit(self):
        for x,y in [('请提醒刘师傅带设备，不对，提醒董师傅。','请提醒董师傅带设备。'),
                    ('封面用淡黄色，不对，蓝色，哦不，还是改成紫色。','封面用紫色。'),
                    ('这瓶果汁一升半，哦不，是半升，给俩人分。','这瓶果汁半升，给俩人分。'),
                    ('锣鼓队排在舞狮队前面，等会儿，我弄反了，排在后面。','锣鼓队排在舞狮队后面。')]:
            self.assertEqual(revise(self.editor,x)[0],y)
            self.assertEqual(resolve(y),y)

    def test_atomic(self):
        for x in ('背景用白色，不对，蓝色，又说错了，不能用绿色。',
                  '那台全机一直没有排水。','药量是两片，不对，三片。','会议定在周二，不对，周三吗？',
                  '订五瓶水，口误，七瓶，不对，三盒。','逐字保留“会议定在周二，不对，周三”。'):
            self.assertEqual(revise(self.editor,x)[0],x)

    def test_partial_predicate(self):
        for x in ('八点要到车站，不对表的话，七点出门也悬。','先检查包装，不对称也不能退。',
                  '选绿色，不，红色，我最后选蓝色，明天给我。'):
            self.assertEqual(revise(self.editor,x)[0],x)


if __name__=='__main__':
    unittest.main()

