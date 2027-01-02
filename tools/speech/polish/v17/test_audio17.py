"""CPU-only contract tests. Synthetic PCM tests binding, not recognition quality."""
import hashlib
import json
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np


MODEL = Path(__file__).resolve().parent
if __name__ == '__main__' and len(sys.argv) > 1:
    MODEL = Path(sys.argv.pop(1)).resolve()
sys.path.insert(1, str(MODEL))
from audio17 import plan, reconcile, spans


def tone(ms):
    return (5000*np.sin(np.arange(ms*16)*.105)).astype('<i2').tobytes()


def packet(pcm, views, i=0, start=0, end=None):
    a = int(start*16+.5)
    b = len(pcm)//2 if end is None else int(end*16+.5)
    key = hashlib.sha256(f'v13:{a}:{b}:'.encode()+pcm[2*a:2*b]).hexdigest()
    return {'acoustic': [dict(i=i, id=key, heard=views)]}


class AudioChecks(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if json.loads((MODEL/'generator.json').read_text('utf8'))['version'] == '1.6':
            from sixteenth import Editor
        else:
            from seventeenth import Editor
        cls.model = Editor(MODEL, 3, backend='cpu').semantic
        cls.pcm = tone(3200)
        cls.src = '我们准备去博参观'
        cls.full = '我们准备去博物馆参观'

    def apply(self, text, y, *, other=None, pcm=None, draft=None, parts=None,
              reviews=None, stats=None, terms=None):
        if pcm is None:
            pcm = self.pcm
        if parts is None:
            parts = [dict(start=0, end=len(pcm)/32, text=text)]
        if reviews is None:
            reviews = packet(pcm, [y, y if other is None else other])
        stats = {} if stats is None else stats
        result = reconcile(self.model, text, draft or text, parts, pcm, reviews, stats, terms)
        self.assertFalse(stats.get('streamFallback'))
        return result, stats

    def test_internal_gap_and_disputed_spelling(self):
        for alt in (self.full, '我们准备去博物管参观'):
            with self.subTest(alt=alt):
                out, stats = self.apply(self.src, self.full, other=alt)
                self.assertEqual(out, self.full)
                self.assertEqual(stats['streamCharacters'], 2)
                self.assertEqual(stats['complexRestored'], 1)
                self.assertEqual(stats['divergentViews'], int(alt != self.full))

    def test_long_gap_and_damaged_neighbor(self):
        for x, y in (('这些课本还是很有意思', '这些课本里面的故事还是很有意思'),
                     ('明天准备去博市参观', '明天准备去博物馆参观'),
                     ('他们刚从图书', '他们刚从图书馆回来'),
                     ('先把门把手修', '先把门把手修好')):
            with self.subTest(x=x):
                out, stats = self.apply(x, y)
                self.assertEqual(out, y)
                self.assertEqual(stats['streamCharacters'], len(y)-len(x))

    def test_short_repair_and_rejected_alternative(self):
        for x, y in (('今天我用手记拍照', '今天我用手机拍照'),
                     ('我们今天去博物管参观', '我们今天去博物馆参观')):
            with self.subTest(x=x):
                out, stats = self.apply(x, y)
                self.assertEqual(out, y)
                self.assertEqual(stats['jointRevision'], 1)
                self.assertEqual(self.apply(y, x)[0], y)

    def test_reject_unconfirmed_and_protected(self):
        for kwargs in (dict(other=self.src), dict(other=''), dict(other='我们准备去博览会参观'),
                       dict(terms=['博']), dict(stats={'protected': 1}), dict(stats={'literal': 1}),
                       dict(stats={'badTiming': 1}), dict(pcm=bytes(len(self.pcm))),
                       dict(pcm=tone(150)), dict(reviews=packet(tone(3300), [self.full]*2))):
            self.assertEqual(self.apply(self.src, self.full, **kwargs)[0], self.src)

    def test_known_loss_type_and_timing(self):
        row = dict(start=0, end=3200, text=self.src, truncated=True)
        for loss, end, expected in (('internal', 3200, self.full), ('tail', 3200, self.src),
                                    ('unknown', 3200, self.src), ('internal', 3201, self.src),
                                    ('internal', float('nan'), self.src)):
            got, _ = self.apply(self.src, self.full, parts=[dict(row, loss=loss, end=end)])
            self.assertEqual(got, expected)

    def test_local_overlay_only(self):
        first = '天气晴朗。'
        x = first + self.src
        rows = [dict(text=first,start=0,end=800), dict(text=self.src,start=800,end=3200)]
        reviews = packet(self.pcm, [self.full]*2, i=1, start=800)
        got, _ = self.apply(x, self.full, parts=rows, reviews=reviews, draft=x+'。')
        self.assertEqual(got, first+self.full+'。')
        for draft in (x+x, first+'已经改过了', first+'我们准备去博，参观'):
            self.assertEqual(self.apply(x, self.full, parts=rows, reviews=reviews, draft=draft)[0], draft)

    def test_sensitive_spans(self):
        for x, y in (
            ('我想把钱给他保管', '我想把钱给他们保管'),
            ('我们约在公园见面', '我们约小王在公园见面'),
            ('明天给他发信息', '明天给她发信息'),
            ('明天我们可以去游泳', '明天我们不可以去游泳'),
            ('准备把资料交给老师', '准备把资料交给张老师'),
            ('明天早上要去接人', '明天早上七点要去接人'),
            ('本月要还三元借款', '本月要还三百元借款'),
            ('预计还需三天时间', '预计还需三个月时间'),
            ('明天准备取文件', '明天准备删除文件'),
            ('这笔交易已经确过了', '这笔交易已经确认过了'),
            ('在书柜里放好课本', '在书柜里放好课本视频开始了'),
            ('我们明天去买菜', '我们明天去买菜。大家好'),
            ('今天见面聊得很开心', '今天见面聊得很开心谢谢大家'),
            ('我在家里写报告', '我在家里写报告的时候'),
            ('这次我们准备', '这次我们准备取消'),
            ('公司名是陆明', '公司名是陆鸣'),
        ):
            with self.subTest(x=x, y=y):
                self.assertFalse(spans(x, y, None))
                self.assertEqual(self.apply(x, y)[0], x)

    def test_plan_limits_and_whole_turn(self):
        row = dict(start=0, end=2150, text='早晨在图书馆里看书')
        picks = plan(self.model, [row], full=True)
        self.assertEqual([p['i'] for p in picks], [0])
        self.assertEqual(plan(self.model, [row], audio_ms=100, full=True), [])
        self.assertEqual(plan(self.model, [row], limit=0, full=True), [])
        self.assertEqual(plan(self.model, [dict(row, text='请保留原文里的姓名')], full=True), [])
        self.assertEqual(plan(self.model, [dict(row, start=-1)], full=True), [])

    def test_error_rollback(self):
        stats = {}
        with patch.object(self.model, 'fill', side_effect=ValueError('unavailable')):
            got = reconcile(self.model, self.src, self.src, [dict(text=self.src,start=0,end=3200)],
                            self.pcm, packet(self.pcm, [self.full]*2), stats)
        self.assertEqual(got, self.src)
        self.assertEqual(stats, {'streamFallback': 1})


if __name__ == '__main__':
    unittest.main()
