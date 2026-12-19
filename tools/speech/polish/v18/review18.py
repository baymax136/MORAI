"""Build the self-contained text review from a validated written18.json."""
import json
from pathlib import Path
import re
import sys
import unicodedata

LABELS = ('asr', '1.7', '1.7-revision', '4B', '1.8', '1.8-revision')


def letters(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', text).casefold())


def distance(a, b):
    if a == b:
        return 0
    prev = list(range(len(b)+1))
    for i, char in enumerate(a, 1):
        row = [i]
        for j, other in enumerate(b, 1):
            row.append(min(row[-1]+1, prev[j]+1, prev[j-1]+int(char != other)))
        prev = row
    return prev[-1]


def payload(source):
    if not source['historyChecks'] or not all(source['historyChecks'].values()):
        raise ValueError('The historical panels need verification')
    result = []
    for panel, rows in source['panels'].items():
        start = len(result)
        for i, r in enumerate(rows, 1):
            if r['input'] != r['output']['asr']:
                raise ValueError('Draft mismatch')
            ref = letters(r['expected'])
            answers = [r['output'][k] for k in LABELS]
            edits = [distance(ref, letters(answer)) for answer in answers]
            resolved = [r['resolved'][k] for k in LABELS] if 'resolved' in r else None
            result.append(dict(p=panel, i=i, g=r['group'], c=r.get('category'), y=r['expected'],
                               x=answers, e=edits, ok=resolved, n=len(ref), term=r.get('term')))
        section = result[start:]
        for i, label in enumerate(LABELS):
            actual = (len(rows), sum(v['e'][i] for v in section), sum(v['e'][i] == 0 for v in section),
                      sum(v['x'][i] == v['x'][0] for v in section))
            record = source['summary'][panel]['all'][label]
            if actual != tuple(record[k] for k in ('n', 'edits', 'exact', 'verbatim')):
                raise ValueError(f'Score mismatch in {panel} / {label}')
    return result


def build(path):
    source = path/'written18.json' if path.is_dir() else path
    rows = payload(json.loads(source.read_text('utf8')))
    template = Path(__file__).with_name('review18.html').read_text('utf8')
    data = json.dumps(rows, ensure_ascii=False, separators=(',', ':')).replace('<', '\\u003c')
    target = source.with_name('review.html')
    target.write_text(template.replace('__ROWS__', data), encoding='utf8')
    print(target, len(rows), 'items', target.stat().st_size, 'bytes')


if __name__ == '__main__':
    build(Path(sys.argv[1]))

