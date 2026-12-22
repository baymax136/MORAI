"""Exercise archive and scoring boundaries without loading an ASR."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys
import unittest
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import replay_modelcodes as replay


class ModelReplay(unittest.TestCase):
    def read(self, ids=('A123',), audio=bytes(12000), **replace):
        stream = BytesIO()
        rows = [dict(id=k, group='check', expect='TES JDG', reference=True,
                     sha=sha256(audio).hexdigest()) | replace for k in ids]
        with ZipFile(stream, 'w') as archive:
            archive.writestr('cases.json', json.dumps(rows))
            for k in ids:
                archive.writestr(k + '.pcm', audio)
        with ZipFile(stream) as archive:
            return replay.read_cases(archive)

    def test_rejects_mismatched_audio_and_invalid_labels(self):
        self.assertEqual(self.read()[0]['expect'], 'TES JDG')
        for options in (dict(ids=('A001', 'B001')), dict(ids=('../A123',)),
                        dict(audio=bytes(12001)), dict(audio=bytes(24)),
                        dict(sha='0'*64), dict(expect='T1S  '), dict(reference='false')):
            with self.subTest(options=options.keys()), self.assertRaises(ValueError):
                self.read(**options)

    def test_tokens_preserve_order_repetitions_and_hyphens(self):
        self.assertEqual(replay.tokens('5 次 T.E.S、I226-V、t 1 s、T．E．S。'),
                         'TES I226-V T1S TES')
        self.assertNotEqual(replay.tokens('英特尔 i226v'), 'I226-V')

    def test_reports_losses_even_if_net_score_increases(self):
        rows = [(dict(id=f'B{i:03}', group='sample', expect='T1S', reference=i < 18),
                 'TES' if i == 0 else 'T1S', 10+i) for i in range(20)]
        result = replay.score(rows)
        self.assertEqual(result['*'], result['sample'])
        self.assertEqual(result['sample'], dict(count=20, correct=19, gained=['B018', 'B019'],
                                                lost=['B000'], p50Ms=19.5, p95Ms=28))


if __name__ == '__main__':
    unittest.main()
