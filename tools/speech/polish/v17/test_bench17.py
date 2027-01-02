"""Fast checks for benchmark integrity. Requires no model or real recording."""
from itertools import product
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from bench17 import VERSIONS, challenge, predict, scenarios
from score17 import (align, common_loss, exact_span, gap_intervals, letters, measure, neutral,
                     omissions, paired, timing)
from intent17 import cases, checks
from revisionbench17 import cases as revision_cases, CONFIRM


class Metrics(unittest.TestCase):
    def test_alignment(self):
        words = [''.join(s) for n in range(5) for s in product('甲乙', repeat=n)]
        for ref, hyp in product(words, repeat=2):
            distance, slots, extras = align(ref, hyp)
            self.assertEqual(distance, align(hyp, ref)[0])
            self.assertEqual(distance, sum(extras) + sum(k < 0 for k in slots))
            self.assertEqual(len(hyp), len(ref) - slots.count(-1) + sum(extras))
            matches = [i for i in slots if i >= 0]
            self.assertEqual(matches, sorted(set(matches)))
            for i, j in enumerate(slots):
                if j >= 0:
                    self.assertEqual(ref[i], hyp[j])

    def test_exact_span(self):
        ref = '甲乙丙丁戊己庚辛'
        self.assertEqual(list(omissions(align(ref, '甲丁辛')[1])), [(1, 3), (4, 7)])
        self.assertTrue(exact_span(align(ref, '甲乙丙丁')[1], 1, 3))
        self.assertFalse(exact_span(align(ref, '甲乙错丙丁')[1], 1, 3))
        self.assertFalse(exact_span(align(ref, '甲乙丁')[1], 1, 3))

    def test_new_insertions(self):
        rows = [dict(input='甲乙', expected='甲乙', output={'test': '甲新增乙'}, ms={}),
                dict(input='丙多丁', expected='丙丁', output={'test': '丙多丁'}, ms={}),
                dict(input='戊辛', expected='戊己庚辛', output={'test': '戊己庚辛'}, ms={})]
        result = measure(rows, 'test')
        self.assertEqual([result[k] for k in ('falseInsertions', 'falseInsertionRows', 'damage', 'spans',
                                              'restored', 'worse', 'better', 'net')], [2, 1, 1, 1, 1, 1, 1, 0])

    def test_shapes(self):
        cases17 = challenge('challenge17')
        self.assertEqual(len(cases17), 192)
        self.assertEqual(len(challenge('challenge16')), 96)
        intervals = gap_intervals()
        self.assertEqual(len(intervals), 64)
        rows = []
        for r in cases17:
            x, y = r['input'], r['expected']
            if x in intervals:
                a, b = r['interval'] = intervals[x]
                self.assertEqual(letters(x), letters(y)[:a] + letters(y)[b:])
                self.assertEqual(int(r['group'][3:]), b - a)
            rows.append(dict(**r, output={'a': y, 'b': x}, ms={}))
        self.assertEqual(measure(rows, 'a')['restored'], 56)
        self.assertEqual(measure(rows, 'b')['restored'], 0)
        self.assertEqual(measure(rows, 'a')['clean'], 104)
        self.assertEqual(paired(rows, 'a', 'b')['wins'], 88)
        self.assertEqual(paired(rows, 'a', 'a')['ci95'], [0, 0])

    def test_intent(self):
        rows = cases()
        self.assertEqual(len(rows), 60)
        revision = next(row for row in rows if row['group'] == 'revision')
        self.assertEqual(checks(revision['input'], revision['patterns'], revision['obsolete']), (True, False))
        self.assertFalse(checks('把两个角色写反了', revision['patterns'], revision['obsolete'])[0])
        self.assertFalse(checks('小胡拍照，小杜签到。', ['小胡.{0,3}签到', '小杜.{0,3}拍照'])[0])

    def test_revision_split(self):
        first = revision_cases(Path(__file__).with_name('corrections17.json'))
        extra = revision_cases(Path(__file__).with_name('confirmation17.json'), CONFIRM)
        self.assertEqual(len({letters(r['input']) for r in cases() + first + extra}), 156)
        for panel in (first, extra):
            self.assertEqual(sum(r['group'] == 'revision' for r in panel), 24)
            self.assertEqual(sum(r['group'] == 'preserve' for r in panel), 24)

    def test_numeric_marks(self):
        self.assertEqual(neutral('增长百分之十五'), neutral('增长15%'))
        self.assertNotEqual(neutral('增长15%'), neutral('增长15'))
        self.assertNotEqual(neutral('1.5元'), neutral('15元'))

    def test_median_and_p95(self):
        self.assertEqual(timing([None, *range(1, 21)]), dict(timed=20, medianMs=10.5, p95Ms=19))

    def test_equal_input(self):
        class Recorder:
            def analyze(self, text, **kw):
                self.kw = kw
                return text, {}
        m = Recorder()
        ev = dict(end=3500, views={'acoustic': []}, truncated={'condition': 'tail', 'gap': 400, 'text': '原稿'})
        predict(m, '原稿', 'loss', b'pcm', ev)
        self.assertEqual(m.kw, {})
        predict(m, '原稿', 'loss+audio', b'pcm', ev)
        self.assertEqual(m.kw['segments'], [{'start': 0, 'end': 3500, 'text': '原稿'}])
        predict(m, '原稿', 'loss+marked', b'pcm', ev)
        self.assertEqual(m.kw['segments'], [{'start': 0, 'end': 3500, 'text': '原稿',
                                              'loss': 'tail', 'truncated': True}])
        self.assertEqual(scenarios('audio', {'loss': []}, '4B'), {'shared': 'shared', 'loss': 'loss'})

    def test_common_review(self):
        def row(text):
            return dict(sha='digest', input=text, output={k: text + k for k in VERSIONS},
                        ms={k: 1 for k in VERSIONS})
        ev = dict(sha='digest', truncated={'text': '甲丁'},
                  views={'acoustic': [{'heard': ['甲乙丙丁', '甲乙丙丁。']}]})
        for other, selection in [('甲乙丙丁。', '甲乙丙丁'), ('甲乙丁', '甲丁')]:
            ev['views']['acoustic'][0]['heard'][1] = other
            combined = common_loss(row('甲丁'), row('甲乙丙丁'), ev)
            self.assertEqual(combined['output']['consensus'], selection)
            self.assertEqual(combined['output']['asr'], '甲丁')
            self.assertTrue(all(combined['output'][label] == selection + label for label in VERSIONS))


if __name__ == '__main__':
    unittest.main()
