"""Local label replays. Generated waveforms and stub readings only."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE))
import codeaudio
import modelcodes


def tone(seconds, frequency=200):
    t = np.arange(round(16000*seconds))/16000
    return np.rint(9000*np.sin(2*np.pi*frequency*t)).astype('<i2').tobytes()


class AlignedLabelTests(unittest.TestCase):
    def test_stretch_keeps_unrelated_speech_and_checks_bounds(self):
        pcm = tone(1.3)
        for factor in (1.25, 1.5, 1.75):
            view = codeaudio.slow_vowel(pcm, 6400, 9600, factor)
            self.assertEqual(len(view), len(pcm)+round(6400*(factor-1)))
            self.assertEqual(view[:12000], pcm[:12000])
            self.assertEqual(view[-18000:], pcm[-18000:])
            self.assertLessEqual(abs(np.frombuffer(view, '<i2').astype(float)).max(), 9000)
        for left, right, factor in ((0, 3200, 1.5), (6400, 8000, 1.5), (6400, 9600, 3)):
            self.assertFalse(codeaudio.slow_vowel(pcm, left, right, factor))

    def test_speech_count_and_isolated_click(self):
        clip, silence = tone(.9), bytes(9600)
        pcm = clip+silence+tone(.04)+silence+clip
        self.assertEqual(len(codeaudio.repeat_clips(pcm, 2)), 2)
        for wrong in (1, 3, 4, 5):
            self.assertFalse(codeaudio.repeat_clips(pcm, wrong))
        self.assertFalse(codeaudio.repeat_clips(clip+clip, 2))
        self.assertFalse(codeaudio.repeat_clips(bytes(52000), 2))
        self.assertFalse(codeaudio.repeat_clips(pcm+b'x', 2))

    def test_cannot_turn_arbitrary_acronyms_or_sentences_into_queries(self):
        for text in ('TS', '字母 T S', '其他品牌TS', '我的验证码是 TS', '骁龙G1S。',
                     '骁龙 G E S。', '骁龙 gs', '骁龙GS 与麒麟BS比较', '骁龙GS，不对，是骁龙GZ',
                     '骁龙G.S@example.com', '骁龙GS/2', '骁龙GS，麒麟GS', '骁龙GS，骁龙PS',
                     '骁龙GS，骁龙GS，骁龙GS，骁龙GS，骁龙GS'):
            with self.subTest(text=text):
                self.assertFalse(modelcodes.repairable(text))

    def _repair(self, text, shape, heard):
        labels = modelcodes.repairable(text)
        self.assertTrue(labels)
        with patch.object(codeaudio, 'ending', return_value=shape):
            return modelcodes.repair_labels(labels, tone(1.6), lambda _: next(heard, ''))

    def test_different_family_and_pair_need_whole_label_and_digit(self):
        for name, letter, suffix in (('麒麟', 'B', 'S'), ('骁龙', 'G', 'S'), ('天玑', 'P', 'Z')):
            original = name+' '+letter+'.'+suffix+'。'
            e, n = name+letter+'E'+suffix, name+letter+'1'+suffix
            result = self._repair(original, ('short', 6400, 9600), iter([name+letter+'一', e, n]))
            self.assertEqual(result.text, name+' '+letter+'1'+suffix+'。')
            self.assertEqual(result.query, e)
            self.assertEqual(result.item.queries, (e, n))
            self.assertEqual(result.item.proposed, letter+'1'+suffix)

    def test_prefix_may_retry_only_when_clipped(self):
        result = self._repair('骁龙GS', ('short', 6400, 9600),
                              iter(['骁龙G', '骁龙G1', '骁龙GES', '骁龙G1S']))
        self.assertEqual(result.code, 'G1S')
        for bad in ('骁龙GE', '骁龙G2', '其他G', ''):
            self.assertIsNone(self._repair('骁龙GS', ('short', 6400, 9600),
                                           iter([bad, '骁龙G1', '骁龙GES', '骁龙G1S'])))
        self.assertIsNone(self._repair('骁龙GS', ('separate', 6400, 9600),
                                       iter(['骁龙GES', '骁龙GES'])))

    def test_missing_letter_is_only_restored_locally(self):
        result = self._repair('骁龙 GS。', ('letter', 6400, 9600), iter(['骁龙GES', '骁龙G.E.S。']))
        self.assertEqual(result.text, '骁龙 GES。')
        self.assertFalse(result.query)
        self.assertIsNone(result.item)
        self.assertIsNone(self._repair('骁龙GS', ('letter', 6400, 9600), iter(['骁龙GES', '骁龙G1S'])))

    def test_disagreement_and_weak_audio_abstain(self):
        for readings in (['骁龙GS'], ['骁龙G1', '麒麟GES', '骁龙G1S'],
                         ['骁龙GES', '骁龙G1S', '骁龙GE'],
                         ['骁龙GES', '骁龙G1S', '麒麟G1'],
                         ['骁龙G1', '骁龙GES', '骁龙G1Z']):
            self.assertIsNone(self._repair('骁龙GS。', ('short', 6400, 9600), iter(readings)))
        self.assertIsNone(self._repair('骁龙GS。', None, iter([])))

    def test_repetitions_require_all_segments_and_one_confirmed_numeric_prefix(self):
        text = '麒麟 B E S，麒麟B.E.S。'
        matches = modelcodes.repairable(text)
        pcm = tone(1.4)+bytes(19200)+tone(1.4)
        short = ('short', 6400, 9600)
        dip = ('dip', 6400, 11840)
        def try_pair(a, b, reads):
            with patch.object(codeaudio, 'ending', side_effect=[a, b]), \
                    patch.object(codeaudio, 'blended_vowel', return_value=0):
                return modelcodes.repair_labels(matches, pcm, lambda _:next(reads, ''))
        result = try_pair(dip, short, iter(['麒麟B1', '麒麟B一。']))
        self.assertEqual(result.text, '麒麟 B1S，麒麟B1S。')
        self.assertEqual(result.item.queries, ('麒麟BES', '麒麟B1S'))
        for a, b in ((dip, None), (short, short), (dip, ('letter', 6400, 9600))):
            self.assertIsNone(try_pair(a, b, iter(['麒麟B1', '麒麟B1'])))
        self.assertIsNone(try_pair(dip, short, iter(['麒麟B1', '麒麟BE'])))
        self.assertIsNone(modelcodes.repair_labels(matches, tone(2), lambda _: self.fail()))

    def test_mixed_pairs_cannot_spread_digits(self):
        text = '天玑 P E Z，天玑 P Z。'
        pcm = tone(1.4)+bytes(19200)+tone(1.4)
        with patch.object(codeaudio, 'ending', return_value=('short', 6400, 9600)):
            result = modelcodes.repair_labels(modelcodes.repairable(text), pcm, lambda _: self.fail())
            self.assertIsNone(result)


if __name__ == '__main__':
    unittest.main()
