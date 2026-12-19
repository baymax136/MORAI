"""Portable CPU tests for the shipped 1.8 policy, including its last revision."""
import sys
import unittest
import hashlib
from pathlib import Path

HOME=Path(__file__).resolve().parent
MODEL=HOME/'model' if (HOME/'model/generator.json').exists() else HOME
sys.path[:0]=[str(HOME),str(MODEL),str(HOME.parent/'morai-polish'/'runtime')]
from delivery18 import Editor,revise
from local import spans


class Contract(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.e=Editor(MODEL,threads=4,backend='cpu')
        cls.e.warm()

    def test_budget(self):
        c=self.e.config
        self.assertEqual((c['version'],c['variant'],c['retainedUnits']),('1.8','1.8',152))
        self.assertEqual(sum((MODEL/name).stat().st_size for name in c['sizes']),244927404)
        for name,code in c['files'].items():
            self.assertEqual(hashlib.sha256((MODEL/name).read_bytes()).hexdigest(),code)
        self.assertEqual(hashlib.sha256((HOME/'final18.py').read_bytes()).hexdigest(),
                         'f0072dac54394caa34ded47c2bc356a2320af329136d91aaa85c9ebe9f32a0dc')

    def test_opt_in(self):
        x='会议定在周二，不对，周三。'
        self.assertEqual(self.e.analyze(x)[0],x)
        self.assertEqual(revise(self.e,x)[0],'会议定在周三。')

    def test_cross(self):
        prefix='园区刚上线低碳技术成果转化服务平台，'
        x='我想了解低碳务平台的入驻流程。'
        y='我想了解低碳技术成果转化服务平台的入驻流程。'
        self.assertEqual(self.e.analyze(prefix+x)[0],prefix+y)
        initial=self.e.analyze(x)[0]
        self.assertEqual(self.e.analyze(x,context=prefix[:-1])[0],y)
        self.assertEqual(self.e.analyze(x)[0],initial)
        self.assertNotEqual(initial,y)

    def test_literal(self):
        for x in ('逐字记录“明天开会，不，后天开会”。','我在，我在等，我在等他回复。','账号是 70821，不能转账。'):
            self.assertEqual(self.e.analyze(x)[0],x)
            self.assertEqual(revise(self.e,x)[0],x)

    def test_ambiguous(self):
        for x in ('座位选楼上，哦不，楼下，等等我看完座位图了，确定选包厢。',
                  '这两个站名都要保留，南门，不对，北门。','老师说周五，不对，周四。','一共两支药，啊不，三支药，剂量不变。'):
            self.assertEqual(revise(self.e,x)[0],x)

    def test_last(self):
        self.assertEqual(revise(self.e,'拿蓝的，不，红的，哎我最后选黄的，给我包起来吧。')[0],'拿黄的，给我包起来吧。')

    def test_no_partial(self):
        x='我从东口进，哦不，从西口进，欸还是南口进方便，你别动。'
        self.assertEqual(revise(self.e,x)[0],x)

    def test_unicode(self):
        self.assertEqual(list(map(list,spans('🎙乙','🎙甲乙'))),[[2,2,2,1]])

    def test_conflicting_subjects(self):
        for s in ('这次聚餐我来订餐厅，啊不，小兰来订餐厅，我负责买饮料。',
                  '叶子背面喷点水，啊我弄反了，只能喷正面，背面不能沾水，小心点。',
                  '报名表上职业写设计师，哎也不对，先写美工，等一下就按工牌写插画师，别加别的。'):
            self.assertEqual(revise(self.e,s)[0],s)

    def test_reject_context(self):
        with self.assertRaises(TypeError):
            self.e.analyze('天气很好。',context=[])


if __name__=='__main__':
    unittest.main()

