"""Protocol checks using authored references only. No inference or network access."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import written18 as w


class WrittenProtocol(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.fixture = w.fixtures(Path(__file__).resolve().with_name('blind18.json'))

    def test_coverage_and_independence(self):
        blind = self.fixture['blind18']
        panels = w.sections(blind, 'blind18')
        expected = dict(revision=48, preserve=48, contextual=48, context=20,
                        contrast=16, intact=48, nearControls=64, dictation=160)
        expected.update({'gap2-8': 28, 'gap4-8': 20})
        self.assertEqual({k: len(panels[k]) for k in expected}, expected)
        self.assertEqual(len(self.fixture)-1, 10)
        for k in range(2, 9):
            self.assertEqual(len(panels['gap'+str(k)]), 4)

    def test_unchanged_vs_reference(self):
        rows = [dict(r, ms={}, output={'before': r['input'], 'after': r['expected']})
                for r in self.fixture['blind18']]
        groups = w.sections(rows, 'blind18')
        scores = {k: {tag: w.score(q, tag) for tag in ('before', 'after')} for k, q in groups.items()}
        w.joint(rows, groups, scores)
        self.assertEqual(scores['revision']['before']['verbatim'], 48)
        self.assertEqual(scores['revision']['before']['resolved'], 0)
        self.assertEqual(scores['revision']['after']['resolved'], 48)
        self.assertEqual(scores['preserve']['before']['verbatimClean'], 48)
        self.assertEqual(scores['gap2-8']['before']['restored'], 0)
        self.assertEqual(scores['gap2-8']['after']['restored'], 28)
        self.assertEqual(scores['contextual']['after']['bothExact'], 48)

    def test_literal_and_normalized_are_distinct(self):
        row = dict(input='小赵，你等等。', expected='小赵，你等等。', ms={},
                   output={'base':'小赵，你等等。', 'candidate':'小赵你等等'})
        score = w.score([row], 'candidate')
        self.assertEqual((score['exact'], score['verbatim'], score['rawExact']), (1, 0, 0))
        result = w.paired([row], 'candidate', 'base')
        self.assertEqual((result['literalLoss'], result['exactLoss']), (1, 0))


if __name__ == '__main__':
    unittest.main()

