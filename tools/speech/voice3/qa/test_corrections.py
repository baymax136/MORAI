"""Offline safety and fidelity cases for spoken recipient, time and role changes."""
from itertools import permutations
from pathlib import Path
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import Mock, patch
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from clocks import Schedule
from corrections import check, layout, resolve
from editor import Editor
from evidence import needs_recheck, verify
from facts import check_polarity
from speech import BPS


AGENDA = ('明天下午三点半开会。等一下，时间改成四点，地点还是八楼二号会议室。'
          '小周负责演示，小林负责记录。我说反了，小林演示。\n小周记录，'
          '先把材料发到内部群，客户那边先别发，等我确认。')
RESULT = ('1. 明天下午 4:00 开会。\n2. 地点还是 8 楼 2 号会议室。\n'
          '3. 小林负责演示，小周负责记录。\n4. 先把材料发到内部群，客户那边先别发，等我确认。')
DELIVERY = '请用装着 RTX 4080 的那台电脑跟说吧 4B 做对比。报告先给小周，哦不对，给小陈，不要发到群里。'
REPORT = '请用装着 RTX 4080 的那台电脑跟说吧 4B 做对比。报告先给小陈，不要发到群里。'


class Corrections(TestCase):
    def setUp(self):
        self.chat = Mock(return_value=('1,2,3,5', {}))
        self.editor = Editor(SimpleNamespace(chat=self.chat))

    def edited(self, source, expected, **opts):
        result = self.editor.write(source, speech=True, **opts)
        self.assertEqual((result['mode'], result['text']), ('edited', expected), source)

    def unchanged(self, source, **opts):
        result = self.editor.write(source, speech=True, **opts)
        self.assertIn(result['mode'], ('review', 'direct', 'exact'), source)
        self.assertEqual(result['text'], source)

    def test_three_recipient_replays_and_model_spelling(self):
        for words in ('说吧 4B', '说把四 B', '说吧四B', '说吧 4B'):
            self.edited(DELIVERY.replace('说吧 4B', words), REPORT)
        self.edited('对比四B和八十四B两个型号，报告先给小林。呃，不对，先给小杨。不要发到群里。',
                    '对比 4B 和 84B 两个型号，报告先给小杨。不要发到群里。')
        self.chat.assert_not_called()

    def test_agenda_retains_every_restriction(self):
        for sep in ('，', '。\n', '。', '；', '\n'):
            self.edited(AGENDA.replace('。\n', sep), RESULT)
        self.assertEqual(self.chat.call_count, 5)
        self.assertNotIn('三点半', self.chat.call_args.args[1])
        self.assertIn('客户那边先别发', self.chat.call_args.args[1])

    def test_writer_cannot_add_instructions_or_change_facts(self):
        for reply in ('1,3,2', '1,1,1', '1,12', '2,3', '1,2,3,4,5,6,7', '1;2;3',
                      '安排在周四，发给所有人', None, ['小李'], {'text': '1,2,3'}):
            self.chat.return_value = (reply, {})
            self.edited(AGENDA, RESULT)
        self.chat.side_effect = TimeoutError()
        self.edited(AGENDA, RESULT)
        self.assertEqual(layout('  ', '1,3'), '  ')

    def test_short_paths_do_not_require_rewriting_other_clauses(self):
        for old, new in permutations(('小杨', '小郑', '老刘', '王老师', '陈经理', '李姐'), 2):
            for action in ('先给', '只发给', '先交给', '直接转交给'):
                source = f'材料{action}{old}，哦不对，给{new}。客户先别发，等我确认。'
                self.edited(source, f'材料{action}{new}。客户先别发，等我确认。')
        self.chat.assert_not_called()

    def test_chain_and_parallel_objects(self):
        self.edited('材料先给小李，哦不对，给小陈，最后改给小黄，等我看完再说。',
                    '材料先给小黄，等我看完再说。')
        self.edited('报告先交给李老师，不对，是交给王老师，不对，交给张老师。',
                    '报告先交给张老师。')
        self.edited('报告给小周，不是小周，是小杨。', '报告给小杨。')
        self.edited('请先把申请表给小吴，呃，给小马才对。', '请先把申请表给小马。')
        self.edited('报告给老陈，哦不对，给小王吧。', '报告给小王吧。')
        self.edited('报告给我，不对，给小陈。', '报告给小陈。')
        self.edited('蓝色那份给小吴，哦不对，给小王。红色那份给小吕，不对，给小乔。',
                    '蓝色那份给小王。红色那份给小乔。')

    def test_time_precision_and_repeated_corrections(self):
        for source, expected in (
            ('后天上午九点半开会，等一下时间改到十点一刻。', '后天上午 10:15 开会。'),
            ('明天下午3:30开会等一下时间改到4:00。', '明天下午 4:00 开会。'),
            ('明天三点开会，改到四点。', '明天 4:00 开会。'),
            ('周四下午三点开会，时间改到四点半，最后改成五点，地点不变。', '周四下午 5:00 开会，地点不变。'),
            ('周五的例会下午四点开，改到五点。', '周五的例会下午 5:00 开。'),
            ('原定明天下午两点开会。开始时间改成三点半。', '明天下午 3:30 开会。'),
            ('下午三点开会，改到上午十点。', '上午 10:00 开会。'),
            ('周四上午九点开始培训，不对，改到十点。', '周四上午 10:00 开始培训。'),
        ):
            self.edited(source, expected)

    def test_two_owners_must_both_be_restated(self):
        for prefix in ('说反了', '我刚才说反了', '刚才分工搞反了', '更正一下'):
            for assignment in ('小张摄影，小赵签到', '摄影由小张负责，签到由小赵负责', '摄影的是小张，签到的是小赵'):
                self.edited(f'小赵摄影，小张签到。{prefix}，{assignment}。', '小张负责摄影，小赵负责签到。')
        self.unchanged('小赵摄影，小张签到。说反了，小张摄影，小赵主持。')
        self.unchanged('小赵摄影，小张签到。说反了，小张摄影，小林签到。')
        self.unchanged('小赵摄影，小张签到。说反了，小赵摄影，小张签到。')
        self.assertIsNone(resolve('小赵摄影，小张签到。说反了，小张摄影。', ()))

    def test_negated_reported_conditional_uncertain_or_withdrawn(self):
        for raw in (
            '报告不要给小周，不对，给小林。',
            '报告给小周，不对，给小陈还是给小杨，暂时没定。',
            '小王说，报告给小周，不对，给小杨。',
            '报告先给小周，不对，给小陈。刚才是个例子。',
            '报告先给小周，不对，给小陈。等一下，刚才说的不要算。',
            '报告先给小周，不对，给小陈。还是先给小周吧。',
            '报告给小周，哦不对，是小陈提出的要求。',
            '报告给小周，不对，给小周和小陈。',
            '报告先给小周，不对，给老王的那部分不要给小陈。',
            '报告给小周，不是小林，是小陈。',
            '把报告给小周，不对，给小陈了吗？',
            '申请表只给小周，哦不对，先给小陈。',
            '申请表交给小周，不对，发给小陈。',
            '方案原来已经给小周，不对，给小林。',
            '如果改期，报告给小周，不对，给小陈。',
            '会议下午三点开始，时间改到四点，我还没答应。',
            '下午三点开会，时间改到四点，还没确定。',
            '下午三点开会，时间改成四点，后来又改了，按最开始说的来。',
            '明天下午三点开会，时间改成四点。这两场会议都要参加。',
            '本来下午三点开会，说是时间改成四点。',
            '小林演示，小李记录。我说反了，小李演示，小林记录。这只是备选方案。',
        ):
            self.unchanged(raw)
        self.chat.assert_not_called()

    def test_distinct_tasks_and_clock_ambiguity(self):
        for raw in ('报告先给小杨，再给小陈。', '报告给小周，如果他没空，再给小杨。',
                    '报告不要给小周，也不要给小杨。', '明天下午三点开会，结束时间改成四点。',
                    '演示时间下午三点，彩排时间改成四点。', '报告给小组，不对，给小区。'):
            self.assertIsNone(resolve(raw, ()), raw)
        for raw in ('下午三点开会，改到十二点。', '明早九点开会，改成十六点。',
                    '明天十五点开会，改成四点。', '下午三点开会，改到四点出发。',
                    '下午三点出发，会议时间改成四点。', '明天下午三点开会，时间改到二十六点。'):
            self.unchanged(raw)
        self.chat.assert_not_called()

    def test_verbatim_terms_and_degraded_mode(self):
        for raw in ('请逐字保留，' + DELIVERY, '他说：“' + DELIVERY + '”', '原话是' + DELIVERY):
            self.unchanged(raw)
        self.unchanged(DELIVERY, mode='exact')
        self.unchanged(DELIVERY, terms=['小周'])
        self.unchanged(AGENDA, terms=['三点半'])
        self.edited(DELIVERY, REPORT, terms=['RTX 4080', '说吧 4B'])
        self.assertEqual(Editor(None).write(DELIVERY, speech=True)['mode'], 'review')
        self.chat.assert_not_called()

    def test_format_checks_reject_changed_identifiers_and_negation(self):
        raw = '请用 RTX 4080 对比 4B 和 84B，不要发给客户。'
        for before, after in (('4B', '4b'), ('4B', 'B'), ('84B', '8.4B'), ('不要', '请'), ('客户', '小林')):
            self.assertFalse(check(raw, raw.replace(before, after), ()))
        self.assertFalse(check('C++ 和 C#', 'C 和 C', ()))
        literal = '地点不变，报告不要发给小杨。'
        self.assertFalse(check_polarity(literal, literal, Schedule(literal)))
        self.assertTrue(check_polarity(literal, literal.replace('不要', ''), Schedule(literal)))
        self.assertTrue(check_polarity('地点不变。', '地点另定。', Schedule('地点不变。')))


class Listening(TestCase):
    line = '评审材料只给老刘啊？不对，给老高。先别发在群里，等我确认之后再说。'
    left = '评审材料只给老刘。'
    right = '啊，不对，给老高。先别发在群里，等我确认之后再说。'

    def probe(self, left=None, right=None, cuts=(BPS,), terms=()):
        pcm = bytes(BPS*4)
        turn = SimpleNamespace(parts=[self.line], spans=[(0, len(pcm))], buf=pcm, rec=object())
        repeats = [self.left if left is None else left, self.right if right is None else right]
        with patch('evidence.pauses', return_value=cuts), patch('evidence.utter', side_effect=repeats):
            return verify(turn, self.line, terms)

    def test_real_cut_and_both_decodes_required(self):
        self.assertTrue(needs_recheck(self.line))
        self.assertFalse(needs_recheck(self.line.replace('啊？', '，啊，')))
        out, msg, unsure = self.probe()
        self.assertFalse(unsure)
        self.assertIn('复听', msg)
        self.assertEqual(out, self.line.replace('啊？', '，啊，'))
        result = Editor(object()).write(out, speech=True)
        self.assertEqual(result['text'], '评审材料只给老高。先别发在群里，等我确认之后再说。')
        for opts in ({'cuts': ()}, {'cuts': (3*BPS,)}, {'left': '给老刘？'}, {'left': '评审材料只给老刘？'},
                     {'right': self.right.replace('老高', '老王')}, {'right': self.right.replace('别', '')},
                     {'right': self.right.replace('，', '？')}, {'terms': ('老刘啊',)}, {'left': RuntimeError()}):
            kept, message, unsure = self.probe(**opts)
            self.assertEqual(kept, self.line)
            self.assertTrue(unsure)
            self.assertIn('回听', message)


if __name__ == '__main__':
    main()
