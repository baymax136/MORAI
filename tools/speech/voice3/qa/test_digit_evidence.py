"""Regression coverage for full vs clipped reads. No recorded user data."""
from pathlib import Path
import sys
import time
import unittest
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import codeaudio
import modelcodes
import speech  # Makes the installed audio helpers available to modelcodes.
from termsearch import TermLookup


def waveform():
    t = np.arange(25600)/16000
    return np.rint(9000*np.sin(2*np.pi*190*t)).astype('<i2').tobytes()


class EvidenceTests(unittest.TestCase):
    def decide(self, label, reads):
        clips = []
        def local(pcm):
            clips.append(pcm)
            return reads[len(clips)-1] if len(clips) <= len(reads) else ''
        matches = modelcodes.repairable(label)
        answer = modelcodes.repair_labels(matches, waveform(), local)
        self.assertLessEqual(len(clips), 4)
        self.assertEqual(len(clips), len(set(clips)))
        return answer

    def test_two_prefixes_for_an_omission(self):
        with patch.object(codeaudio, 'ending', return_value=('short', 6400, 9600)):
            readings = ['麒麟B1', '麒麟BEX', '麒麟BEX', '麒麟B一']
            decision = self.decide('麒麟 BX。', readings)
            self.assertEqual(decision.text, '麒麟 B1X。')
            self.assertEqual(decision.item.queries, ('麒麟BEX', '麒麟B1X'))
            for bad in (readings[:-1], readings[:-1]+['麒麟BE'],
                        ['麒麟B', '麒麟B1', '麒麟BEX', '麒麟BEX'],
                        ['麒麟B1', '麒麟B1X', '麒麟BX', '麒麟B一'],
                        ['麒麟B1', '麒麟B1Z', '麒麟B1X'],
                        ['麒麟BE', '麒麟B1', '麒麟BEX', '麒麟B1X']):
                self.assertIsNone(self.decide('麒麟BX', bad))

    def test_explicit_numeric_reading_handles_case_but_preserves_prose(self):
        for word, result in [('麒麟，b数字二x。', '麒麟B2X。'), ('天玑p 数字 0 z', '天玑P0Z'),
                             ('华为麒麟 k数字幺c。', '华为麒麟 K1C。')]:
            self.assertEqual(modelcodes.render(word), result)
            self.assertEqual(modelcodes.render(result), result)
        for text in ('x数字二y', '麒麟B数字ES。', '请保留麒麟b数字二x', '麒麟b数字二x，别修改',
                     '麒麟 b数字3.5x', '订单号 b数字3x', '麒麟b数字二x.org'):
            self.assertEqual(modelcodes.render(text), text)

    def test_letter_after_marker_needs_actual_number_in_complete_reread(self):
        for anchor, a, b in [('华为麒麟', 'V', 'M'), ('骁龙', 'P', 'Z'), ('天玑', 'G', 'X')]:
            label = anchor+' '+a.lower()+' 数字 e '+b.lower()+'。'
            before = anchor+a+'数字'
            full = before+'E'+b
            number = before+'一'
            for reads in ([full, number+b], [number+b, full], [number+b, number+b]):
                result = self.decide(label, reads)
                self.assertEqual(result.text, anchor+' '+a+'1'+b+'。')
                self.assertEqual(result.item.queries, (anchor+a+'E'+b, anchor+a+'1'+b))
            for reads in ([full, full, number, number], [full, before+'E', number, number],
                          [full, number, before+'二', number],
                          [full, number], [before+'1S', number, number],
                          [number+b, '另一种型号'], [anchor+a+'E'+b, number, number]):
                self.assertIsNone(self.decide(label, reads))

    def test_no_query_from_bare_text_or_revisions(self):
        self.assertIsNone(self.decide('麒麟B数字EX。', []))
        for text in ('B 数字 E X', '麒麟E数字EX。', '麒麟B数字EE', '麒麟B字母EX',
                     '请读麒麟B数字EX', '麒麟 B 数字 E X，不对', '麒麟B数字EX.com',
                     '华为麒麟B数字EX/2', '麒麟B数字EV\n麒麟B数字EZ'):
            self.assertFalse(modelcodes.repairable(text))
            self.assertIsNone(modelcodes.suspect(text))

    def test_unresolved_marker_never_needs_layout_generation(self):
        from editor import Editor
        editor = Editor(None)
        for source in ('麒麟B数字EX。', '骁龙 P 数字 E Z。', '天玑g数字e x。'):
            self.assertTrue(modelcodes.label(source))
            result = editor.write(source, speech=True, mode='edit')
            self.assertEqual(result['mode'], 'direct')
            self.assertEqual(modelcodes._compact(result['text']), modelcodes._compact(source))
            self.assertEqual(editor.write(source, speech=True, mode='exact')['text'], source)
        for text in ('B数字EX', '请写麒麟B数字EX。', '麒麟B数字EX，不对', '骁龙P数字EZ/2'):
            self.assertFalse(modelcodes.label(text))

    def test_incomplete_silent_or_oversized_marker_cannot_start_replay(self):
        matches = modelcodes.repairable('麒麟B数字EX。')
        self.assertTrue(matches)
        for bad in (b'', bytes(26000), bytes(32000*8), waveform()+b'x'):
            self.assertIsNone(modelcodes.repair_labels(matches, bad, lambda _: self.fail()))


class SearchReuseTests(unittest.TestCase):
    def setUp(self):
        self.calls = []
        self.veto = False
        def fetch(provider, query):
            self.calls.append((provider,query))
            if query.endswith('P1X'):
                return (query+'芯片', query+'处理器参数')
            if self.veto:
                return (query+'芯片',)
            return ('华为麒麟系列',)
        self.lookup = TermLookup(None, fetch)
        self.addCleanup(self.lookup.close)

    def resolve(self, letters, replay=lambda:1):
        text = '华为麒麟'+letters
        item = modelcodes.suspect(text)
        self.assertTrue(item)
        return self.lookup.resolve_model(text, item, replay)

    def test_exact_spelling_reuses_only_positive_votes_without_extending_ttl(self):
        self.assertEqual(self.resolve('PEX')[0], '华为麒麟P1X')
        old = next(iter(self.lookup.cache.values()))[0]
        self.assertEqual(len(self.calls), 4)
        self.assertEqual(self.resolve('PLX', lambda:0)[0], '华为麒麟PLX')
        self.assertEqual(len(self.calls), 4)
        fixed, stats = self.resolve('PLX')
        self.assertEqual(fixed, '华为麒麟P1X')
        self.assertEqual((stats['cached'],stats['searched']), (1,1))
        self.assertEqual(len(self.calls), 6)
        self.assertTrue(all(query.endswith('PLX') for _,query in self.calls[-2:]))
        self.assertEqual(len(self.lookup.cache), 2)
        self.assertLessEqual(max(exp for exp,_ in self.lookup.cache.values()), old+1e-6)
        self.assertEqual(self.resolve('PEX', lambda:0)[0], '华为麒麟PEX')

    def test_new_control_can_veto_reused_spelling(self):
        self.resolve('PEX')
        self.veto = True
        self.assertEqual(self.resolve('POX')[0], '华为麒麟POX')
        self.assertEqual(len(self.calls), 6)

    def test_expired_votes_and_other_products_are_never_reused(self):
        self.resolve('PEX')
        key, (_, votes) = next(iter(self.lookup.cache.items()))
        self.lookup.cache[key] = (time.perf_counter()-.01, votes)
        self.assertEqual(self.resolve('PLX')[1]['searched'], 2)
        self.assertEqual(len(self.calls), 8)
        self.assertEqual(self.resolve('PLZ')[1]['searched'], 2)
        self.assertEqual(len(self.calls), 12)


if __name__ == '__main__':
    unittest.main()
