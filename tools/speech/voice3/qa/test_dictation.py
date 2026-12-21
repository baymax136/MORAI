"""Independent dictation, protective cases and early worker protocol tests."""
import json
from pathlib import Path
import sys
from threading import Event
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
from editor import Editor
from evidence import verification_audio, verify
from speech import BPS
from voice import Voice


SAMPLES = {row['id']: row['source'] for row in json.loads(
    (HERE/'dictation.json').read_text(encoding='utf-8'))}


class ScopeChecks(TestCase):
    def test_final_weekday_only_when_explicitly_restated(self):
        editor=Editor(None)
        for event,old,final,when,clock in (
                ('会议','周四','周三','下午两点半','下午 2:30'),
                ('技术评审','星期二','星期一','上午九点','上午 9:00')):
            s=event+'改到'+old+'？不对，还是'+final+when+'。'
            self.assertEqual(editor.write(s,speech=True)['text'],event+'仍定在'+final+clock+'。')
            self.assertEqual(editor.write(s,speech=True,mode='exact')['text'],s)
            for unclear in ('如果'+s, '听说'+s, s.replace('还是','可能还是'),
                            s.replace(when,''), s.replace(when,'下午待定'), s[:-1]+'吗？'):
                self.assertIn(old,editor.write(unclear,speech=True)['text'])

    def edit(self, key, **opts):
        return Editor(None).write(SAMPLES[key], speech=True, **opts)

    def test_known_and_unknown_offsets(self):
        for key, final, related in (('U01', '上午 9:50', '具体早多久还没定'),
                                    ('U02', '下午 2:40', '具体晚多久还没定')):
            result = self.edit(key)
            self.assertEqual(result['mode'], 'edited')
            self.assertIn(final, result['text'])
            self.assertIn(related, result['text'])
            self.assertIn('不变', result['text'])
        self.assertIn('我们已经订好了', self.edit('U01')['text'])

    def test_change_one_role_and_not_the_other(self):
        a, b = (self.edit(k)['text'] for k in ('U03', 'U04'))
        self.assertIn('小周负责演示，小陈负责记录', a)
        self.assertNotIn('小林', a)
        self.assertIn('资料只发给参会的人', a)
        self.assertIn('小刘负责介绍，小张负责主持', b)
        self.assertIn('录音先不要公开', b)
        for prefix in ('小李说，', '如果批准，', '我建议，'):
            r = Editor(None).write(prefix+SAMPLES['U03'])
            self.assertNotEqual(r['mode'], 'edited')
        self.assertEqual(self.edit('U03', terms=['小林'])['mode'], 'review')

    def test_first_person_and_open_decision(self):
        for key in ('U05', 'U06'):
            text = self.edit(key)['text']
            self.assertIn('我们', text)
            self.assertIn('\n\n我', text)
            self.assertIn('再决定是否', text)
        self.assertIn('核对过', self.edit('U05')['text'])

    def test_rollback_retains_reason_and_exception(self):
        a, b = (self.edit(k)['text'] for k in ('U07', 'U08'))
        for phrase in ('明天订 5 份盒饭', '2 份不放辣椒', '请假'):
            self.assertIn(phrase, a)
        for phrase in ('下午买 4 杯奶茶', '1 杯不加冰', '同事已经走了'):
            self.assertIn(phrase, b)
        self.assertNotIn('五杯', b)
        for change in ('两份', '三份', '六份'):
            r = Editor(None).write(SAMPLES['U07'].replace('最后还是五份', '最后还是'+change))
            self.assertNotEqual(r['mode'], 'edited')

    def test_dates_stay_inside_the_right_condition(self):
        a, b = (self.edit(k)['text'] for k in ('U09', 'U10'))
        self.assertIn('如果明天下雨，那就改为周四出发', a)
        self.assertNotIn('周三', a)
        self.assertIn('明天要是天晴，还是明天走', a)
        self.assertIn('要是今天来不及，就后天再提交', b)
        self.assertIn('今天要是能做完，还是今天提交', b)
        r = Editor(None).write(SAMPLES['U10'].replace('后天再提交', '后天再出发'))
        self.assertNotEqual(r['mode'], 'edited')

    def test_ranges_and_tentative_corrections_are_not_commitments(self):
        for text in (
            SAMPLES['U07'].replace('五份', '三四份'),
            SAMPLES['U07'].replace('两份', '一两份'),
            SAMPLES['U10'].replace('是后天', '应该是后天'),
            SAMPLES['U09']+'我还得再问问。',
            SAMPLES['U03']+'不过要先问问他们。',
        ):
            result = Editor(None).write(text, speech=True)
            self.assertNotIn(result['mode'], ('layout', 'edited'))
            self.assertEqual(result['text'], text)

    def test_keep_concrete_list_scope(self):
        for key, count in (('U11', 2), ('U12', 4)):
            a = self.edit(key)['text'].splitlines()
            self.assertEqual(len(a), count+2)
            self.assertTrue(all(a[n].startswith(str(n)+'. ') for n in range(1, count+1)))
            self.assertIn('一起', a[-1])
        self.assertIn('不要发给客户', self.edit('U11')['text'].splitlines()[1])
        self.assertIn('先不要打印发票', self.edit('U12')['text'].splitlines()[3])

    def test_unknown_or_ambiguous_remains_literal(self):
        for key in SAMPLES:
            self.assertEqual(self.edit(key, mode='exact')['text'], SAMPLES[key])
            if int(key[1:]) >= 13:
                r = self.edit(key)
                self.assertNotIn(r['mode'], ('edited', 'layout'))
                self.assertEqual(r['text'], SAMPLES[key])

    def test_boundary_padding_keeps_quiet_onsets_and_all_following_audio(self):
        phrase = b'\x00\x80' + bytes(BPS) + b'\x00\x20'
        onset = b'\x60\x00' * (16000 * 240 // 1000)
        self.assertEqual(verification_audio(bytes(BPS) + onset + phrase), onset + phrase)
        for short in (b'', bytes(BPS), phrase, onset + phrase, onset[:320] + phrase):
            self.assertEqual(verification_audio(short), short)

    def test_acoustic_confirmation_requires_two_complete_agreements(self):
        a, b = SAMPLES['U03'].split('。资料')
        b = '资料'+b
        src = a+'？\n'+b
        turn = SimpleNamespace(rec=None, parts=[a+'？', b], buf=bytes(10*BPS),
                               spans=[(0, 8*BPS), (8*BPS, 10*BPS)])
        whole, tail = a+'。'+b, a[a.index('小周'):]+'。'+b
        for left, right, ok in ((whole, tail, True), (whole, tail.replace('小陈', '小周'), False),
                                (whole, tail.replace('小周。', '小周？'), False), (a+'？'+b, tail, False)):
            with patch('evidence.pauses', return_value=[2*BPS]), patch('evidence.utter', side_effect=[left, right]):
                result, _, unsure = verify(turn, src, ())
                self.assertEqual(unsure, not ok)
                self.assertEqual(result, src.replace('？', '。') if ok else src)


class StreamingBoot(TestCase):
    def simulate(self, fail=False):
        events = []
        barrier, started = Event(), Event()
        engine = Voice(HERE, events.append)

        def warm(_editor):
            started.set()
            if not barrier.wait(3) or fail:
                raise RuntimeError('editor not ready')

        with patch('voice.Audio') as audio, patch('voice.Decoder') as dec, patch('voice.Editor.warm', warm):
            audio.return_value.rec.backend = 'cpu'
            dec.return_value.start.return_value = dec.return_value
            try:
                engine.start(stream_early=True)
                self.assertTrue(started.wait(1))
                self.assertEqual([r['event'] for r in events], ['loading'])
                self.assertTrue(events[0]['streaming'])
                self.assertIsNone(engine.llm)
                engine.token = 87
                engine.emit('draft', live='听写')
                barrier.set()
                engine.warming.result(3)
                self.assertEqual([(r['id'], r['event']) for r in events],
                                 [(0, 'loading'), (87, 'draft'), (0, 'ready')])
                self.assertEqual(events[-1]['llm'], not fail)
            finally:
                barrier.set()
                engine.close()
            dec.return_value.close.assert_called_once()

    def test_stream_while_warming(self):
        self.simulate()

    def test_degraded_worker_still_transcribes(self):
        self.simulate(fail=True)


if __name__ == '__main__':
    main()
