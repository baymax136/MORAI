"""Local unit tests for the text-only revision policy; no recordings required."""
import unittest
from unittest.mock import Mock

from spoken17 import BLOCK, CUE, resolve, revise


class SpokenChecks(unittest.TestCase):
    def changes(self, pairs):
        for src, expected in pairs:
            with self.subTest(src=src):
                self.assertEqual(resolve(src), expected)
                self.assertEqual(resolve(expected), expected)

    def keep(self, *texts):
        for src in texts:
            with self.subTest(src=src):
                self.assertEqual(resolve(src), src)

    def test_chain_updates_same_slot(self):
        self.changes([
            ('封面用淡黄色，不对，蓝色，哦不，还是改成紫色。','封面用紫色。'),
            ('下周一集合，口误，改到周二，我又说错了，周三。','下周三集合。'),
            ('计时设为三分钟，哎不，五分钟，再更正一下，十分钟。','计时设为十分钟。'),
            ('我想去书店，说错了，去花店，后来再决定。','我想去花店，后来再决定。')])

    def test_partial_chain_never_commits(self):
        self.keep('订五瓶水，口误，七瓶，不对，三盒。',
                  '背景用白色，不对，蓝色，又说错了，不能用绿色。',
                  '我们在周日开会，口误，周二，不对，地点等消息。')

    def test_repeated_frames(self):
        self.changes([
            ('请许姐代收快递，啊不是，请高姐代收，放柜子里。','请高姐代收快递，放柜子里。'),
            ('先在南楼门口接我，哦不，在北楼门口接我。','先在北楼门口接我。'),
            ('他今天负责来送货，我想订一杯拿铁，算了，换成绿茶。','他今天负责来送货，我想订一杯绿茶。'),
            ('我喜欢吃咖喱饭，改口，吃炒饭。','我喜欢吃炒饭。'),
            ('把相片交给文员，我说错了，交给主管。','把相片交给主管。')])

    def test_typed_suffix(self):
        self.changes([
            ('那天早上七点半去公园，口误，是八点。','那天早上八点去公园。'),
            ('班车到站时间是8:30，不对，9:55。','班车到站时间是9:55。'),
            ('活动定在下周二上午八点，更正为周三下午四点。','活动定在下周三下午四点。'),
            ('请订九张车票，我数错了，订十一张，留好小票。','请订十一张车票，留好小票。'),
            ('请买 12 支铅笔，啊不是，16 支。','请买 16 支铅笔。'),
            ('沿岸走2.5公里，口误，3.5公里。','沿岸走3.5公里。'),
            ('下个月十号发车，我看错了，是十一号。','下个月十一号发车。')])

    def test_no_punctuation(self):
        self.changes([('我们八点集合哦不九点集合','我们九点集合'),
                      ('下午两点到店我刚才说错了是四点到店','下午四点到店')])

    def test_quotes_and_literal_instructions(self):
        self.keep('台词是周一，不对，周三。','请照着念周五，不对，周六。',
                  '他说天蓝色，不对，是湖蓝色。','老板说“去西门，不对，去东门”。',
                  '登记的时候写「张华，不对，张桦」。','保留原文，档期是六月，不对，七月。',
                  '词语解释写蓝色，不对，绿色，这两个例子都要写。',
                  '例句里的时间是两点，不对，四点。')

    def test_qualifications_and_questions(self):
        self.keep('我没有说错，改到周六是你的意思。','如果时间不对，改成早上七点。',
                  '明天要是天气不对，先回家。','去西安，不对，是因为客户取消了。',
                  '写日期的地方是周日，不对，是周一吗？','你是不是说错了，班车是八点。',
                  '短信标错了时间，不对，应该先核实。','数据不对，改为手动核实。',
                  '电视上说开会的时间不对，是下周一。','明早开会，不对，下午也行。',
                  '这段路线只有三公里，不对，四公里也可以。')

    def test_no_authorization_or_reversal(self):
        self.keep('要转账给王强，不对，给刘强。','删除旧订单，等一下，删除新订单。',
                  '报价写五元，口误，七元。','下午吃药两片，说错了，三片。',
                  '请给运维组授权，改一下，给客服组授权。','请把密码设成红色，不对，是蓝色。',
                  '先保留录音，等等，我收回这句话，直接删除录音。',
                  '把压缩文件删除，我收回这句话，保留备份。',
                  '手机号尾号是 0023，哦不，是 0024。')

    def test_role_and_quantity_conflicts(self):
        self.keep('我选白色，不对，她选绿色。','你到南门接我，不对，到北门接他。',
                  '周一开班，周三转班，两次都记下来。','昨天买两杯，不对，三瓶。',
                  '要四张纸，不对，七包。','集合时间是16:09，不对，16:90。',
                  '排练用三十分钟，我说错了，三十秒。','有十五人参加，不对，十个组。',
                  '先吃午饭，等一等，吃点水果。','我要红色，不对，蓝色也不要。')

    def test_malformed_speech(self):
        self.keep('','不对，是蓝色。','等会儿，先拿包。','我们选蓝色，不对，',
                  '蓝色，不对，红色，但只要晴天才行。','a'*257+'，不对，蓝色。')

    def test_api_never_sends_ambiguous_revision_to_legacy_editor(self):
        editor = Mock()
        src = '车票订在周四，等一下，先别改。'
        self.assertIsNotNone(CUE.search(src))
        self.assertIsNotNone(BLOCK.search('“测试”'))
        self.assertEqual(revise(editor,src),(src,{'revisionDeferred':1}))
        self.assertEqual(revise(editor,'改用红色，不对，绿色。'),('改用绿色。',{'explicitRevision':1}))
        editor.analyze.assert_not_called()

    def test_ordinary_input_delegates_to_faithful_mode(self):
        editor = Mock()
        editor.analyze.return_value = ('晚安。',{'cudaLoaded':0})
        self.assertEqual(revise(editor,'晚安'),editor.analyze.return_value)
        editor.analyze.assert_called_once_with('晚安',faithful=True)


if __name__=='__main__':
    unittest.main()
