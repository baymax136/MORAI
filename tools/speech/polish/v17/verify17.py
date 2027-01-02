"""Exercise the inherited tidy contract, plus the new default dictation and audio gate."""
from collections import Counter
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

MODEL=Path(sys.argv.pop(1)).resolve() if len(sys.argv)>1 else Path(__file__).resolve().parent
sys.path.insert(0,str(MODEL))
from seventeenth import Editor
from document17 import Editor as Document
from test_audio17 import AudioChecks, packet, tone
import test_audio17
import contract16

test_audio17.MODEL=contract16.MODEL=MODEL


class Legacy(contract16.Checks):
    @classmethod
    def setUpClass(cls):
        cls.e=Editor(MODEL,4,faithful=False)

    def test_budget_and_hashes(self):
        config=self.e.config
        self.assertEqual(config['version'],'1.7')
        self.assertEqual(config['bytes'],sum((MODEL/f).stat().st_size for f in config['sizes']))
        self.assertLessEqual(config['bytes'],245416096)
        for f,code in config['files'].items():
            self.assertEqual(contract16.digest(MODEL/f),code)

    def test_paste_scope(self):
        doc=Document(MODEL,3,faithful=False)
        s='我在，我在等，我在等他回复。\n标题用白色，不对，用红色。边框保持原样。'
        self.assertEqual(doc.polish(s),'我在等他回复。\n标题用红色。边框保持原样。')
        self.assertEqual(doc.polish(s+'全文保持原样。'),s+'全文保持原样。')
        self.assertEqual(doc.polish(s,segments=[]),self.e.polish(s,segments=[]))

    # In 1.7 direct semantic.restore() cannot authorize a repair without
    # PCM and its digest. Test the same examples through the full pipeline.
    def check_audio(self,x,y,*,silent=False,alt=None,stale=False):
        raw=bytes(3200*32) if silent else tone(3200)
        views=packet(raw,[y,alt or y])
        if stale:
            views['acoustic'][0]['id']='stale'
        with patch('fourteenth.Editor.analyze',return_value=(x,{})):
            got,trace=self.e.analyze(x,segments=[dict(text=x,start=0,end=3200)],pcm=raw,reviews=views)
        self.assertEqual(got,x if silent or stale or alt else y)
        self.assertFalse(trace.get('semanticFallback') or trace.get('streamFallback'))

    def test_omission(self):
        x='我在图书里借了很多书'
        y='我在图书馆里借了很多书'
        for kwargs in ({},{'silent':True},{'stale':True},{'alt':x}):
            self.check_audio(x,y,**kwargs)
        self.assertEqual(self.e.semantic.restore(x,[y,y],Counter()),x)

    def test_review_extensions(self):
        for x,y in [('今天骑自车去公司上班','今天骑自行车去公司上班'),
                    ('他从口袋拿出来钥匙','他从口袋里面拿出来钥匙'),
                    ('早晨起床后先刷牙再洗','早晨起床后先刷牙再洗脸')]:
            self.check_audio(x,y)
            self.check_audio(x,y,alt=x)

    def test_disallow_side_speech(self):
        for x,y in [('刚才我们聊到了天气','刚才我们聊到了天气大家好'),
                    ('我们明天会开会','我们明天不会开会'),
                    ('注意保管这张卡','注意保管这张卡密码'),
                    ('你们明天回家','你们明天三点回家'),
                    ('请把资料交给老师','请把资料交给王老师')]:
            raw=tone(3200)
            s,_=self.e.analyze(x,segments=[dict(text=x,start=0,end=3200)],pcm=raw,reviews=packet(raw,[y,y]))
            self.assertEqual(contract16.split(s)[0],contract16.split(x)[0])


class Default(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.e=Editor(MODEL,3)

    def test_preference_symmetry(self):
        s=self.e.semantic
        x,y='我们准备去博参观','我们准备去博物馆参观'
        self.assertAlmostEqual(s.evidence(x,y)+s.evidence(y,x),1,places=3)
        self.assertGreater(s.evidence(x,y),.7)
        self.assertEqual(s.evidence(x,x),.5)

    def test_critical(self):
        for x in ['我的验证码是 00179。','原话是“从地站出来再往前走”。','我在，我在等，我在等他回复。',
                  '先不要提交，等确认之后再说。','我不想把图书管理员改成别的称呼。']:
            self.assertEqual(self.e.polish(x),x)
        self.assertNotIn('物馆',self.e.analyze('我们准备去博参观',terms=['去博'])[0])

    def test_missing(self):
        for x,t in [('从地站出来再往前走','地铁站'),('我们准备去博参观','博物馆')]:
            got,st=self.e.analyze(x)
            self.assertIn(t,got)
            self.assertFalse(st.get('semanticFallback'))

    def test_audio_long_and_soft_pause(self):
        raw=tone(3200)
        for x,y in [('我们准备去博，参观','我们准备去博物馆参观'),
                    ('这些课本还是很有意思','这些课本里面的故事还是很有意思')]:
            out,st=self.e.analyze(x,segments=[dict(text=x,start=0,end=3200)],pcm=raw,reviews=packet(raw,[y,y]))
            self.assertIn(y,out)
            self.assertEqual(st.get('jointRecovery'),1)

    def test_do_not_take_a_nearby_number(self):
        s=self.e.semantic
        for x in ['大门下午两点开放，今天大门开放。','他先去图书馆里借书，不对，去图里借书。']:
            self.assertIsNone(s.reprise(x))

    def test_copy_in_same_turn(self):
        x='请安排参观国家历史博物馆展厅，听说国家展厅非常漂亮。'
        y='请安排参观国家历史博物馆展厅，听说国家历史博物馆展厅非常漂亮。'
        self.assertEqual(self.e.semantic.reprise(x),y)
        self.assertIsNone(self.e.semantic.reprise('原文是'+x))


if __name__=='__main__':
    unittest.main()

