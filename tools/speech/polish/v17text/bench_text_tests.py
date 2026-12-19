"""Offline integrity checks for the blind, guard and speech scorecards."""
from pathlib import Path
import sys
import unittest

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bench_text import SameDraft, WRITTEN, letters, unseen, written
from bench_text_score import (LABELS, cause, guard, impact, metric, natural, sections)


FIXTURE = HERE / 'blind_text.json'


class Evaluation(unittest.TestCase):
    def test_new_material(self):
        rows = unseen(FIXTURE)
        self.assertEqual(len(rows), 328)
        prior = {letters(r[k]) for name in WRITTEN[:-2] for r in written(name, None) for k in ('input', 'expected')}
        self.assertEqual(set(), prior.intersection(letters(r[k]) for r in rows for k in ('input', 'expected')))
        for r in rows:
            if 'interval' in r:
                a, b = r['interval']
                target = letters(r['expected'])
                self.assertEqual(target[:a]+target[b:], letters(r['input']))
                self.assertEqual(b-a, int(r['group'][3:]))
        totals = sections(rows)
        self.assertEqual([len(totals[k]) for k in ('gap2-8', 'context', 'cleanOnly', 'revision')], [84, 48, 164, 32])

    def test_precise_correction(self):
        samples = [dict(input=x, expected=y, output={'test': z}, ms={}) for x, y, z in [
            ('甲乙', '甲乙', '甲丁'), ('甲乙', '甲乙', '甲乙'), ('甲丁', '甲乙丙丁', '甲乙丙丁'),
            ('丁戊', '丁戊己庚', '丁戊己')]]
        s = metric(samples, 'test')
        self.assertEqual((s['retained'], s['corrected'], s['damage'], s['spans'], s['restored']), (1, 1, 1, 2, 1))
        self.assertEqual(s['initialErrors'], 2)
        self.assertEqual(s['better'], 2)
        self.assertEqual(impact(samples, 'test')['substitution']['damage'], 1)
        self.assertEqual(cause('嗯嗯，好的。', '好的。'), 'hesitation')

    def test_guard(self):
        original = written('guard', None)
        for r in original:
            r['output'] = dict.fromkeys(LABELS, r['input'])
        result = guard(original)
        self.assertEqual((result['n'], result['distinct']), (736, 700))
        self.assertEqual(result['casesSHA256'], '1a17106d6748f48f4f93dc551d9b6de3d6df3c1d01e50086554c9518e50df9f7')
        self.assertEqual(result['summary']['all']['text']['preserved'], 736)

    def test_natural_alignment(self):
        rows = [dict(input='甲己', other='甲乙丙丁戊己', expected='甲乙丙丁戊己',
                     output={'a': '甲乙丙丁戊己', 'b': '甲乙丙错丁戊己'})]
        result = natural(rows, letters)
        self.assertEqual((result['n'], result['han'], result['long'], result['otherASR']), (1, 1, 1, 1))
        self.assertEqual((result['a'], result['b']), (1, 0))

    def test_cache_scope(self):
        class Recorder:
            def analyze(self, text, **kwargs):
                return text, kwargs
        obj = SameDraft(Recorder(), '同一稿件', '已处理', {'edited': 1})
        self.assertEqual(obj.analyze('同一稿件', faithful=True)[0], '已处理')
        self.assertEqual(obj.analyze('同一稿件', faithful=False)[0], '同一稿件')
        self.assertEqual(obj.analyze('另一份稿件', faithful=True)[0], '另一份稿件')
        self.assertEqual(obj.analyze('同一稿件', terms=['同一稿件'])[0], '同一稿件')


if __name__ == '__main__':
    if len(sys.argv) >= 2 and not sys.argv[1].startswith('-'):
        FIXTURE = Path(sys.argv.pop(1))
    unittest.main()
