"""Generate review.html locally from the frozen text-only report files."""
from difflib import SequenceMatcher
from pathlib import Path
import json
import re
import sys
import unicodedata


# Do not discover or glob for fixtures. Only these authored panels may export
# a prompt, a reference or model output. Audio and guard data are aggregates.
AUTHORED = ('blind', 'challenge17', 'challenge16', 'intent17', 'corrections17', 'confirmation17')
LABELS = ('asr', '1.7', '1.7-revision', 'text', 'text-revision', '4B')


def read(path):
    return json.loads(path.read_text('utf8'))


def letters(text):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', text).casefold())


def distance(ref, text):
    if ref == text:
        return 0
    prev = list(range(len(text)+1))
    for i, a in enumerate(ref, 1):
        row = [i]
        for j, b in enumerate(text, 1):
            row.append(min(row[-1]+1, prev[j]+1, prev[j-1]+(a != b)))
        prev = row
    return prev[-1]


def example(row, i):
    src, ref = row['input'], row['expected']
    if src != row['output']['asr']:
        raise ValueError('Inconsistent ASR input')
    parts, errors = {}, {}
    for key in LABELS + ('ref',):
        output = ref if key == 'ref' else row['output'][key]
        errors[key] = distance(letters(ref), letters(output))
        parts[key] = [[output[start:end], int(op != 'equal')]
                      for op, _, _, start, end in SequenceMatcher(None, src, output, autojunk=False).get_opcodes()
                      if start < end]
    entry = dict(id=i, group=row['group'], parts=parts, errors=errors)
    if 'facts' in row:
        entry.update(facts=row['facts'], resolved=row['resolved'])
    return entry


def examples(root, key, summary):
    src = read(root / (key+'-text.json'))
    if src['summary'] != summary:
        raise ValueError('Mismatched text panel '+key)
    rows = [example(row,i) for i,row in enumerate(src['rows'],1)]
    for label in LABELS:
        scores = summary['all'][label]
        errors = [r['errors'][label] for r in rows]
        if (len(rows), sum(errors), errors.count(0)) != (scores['n'], scores['edits'], scores['exact']):
            raise ValueError('Text checksum failed for '+key+' / '+label)
    return rows


def build(root):
    scores = read(root/'scores-text.json')
    guard = read(root/'guard-text.json')
    latency = read(root/'latency-text.json')
    if latency['inputs'] != scores['inputs']['blind']['inputs']:
        raise ValueError('Timing run and benchmark have different prompts')
    data = {k:scores[k] for k in ('recordings','duration','summary','paired')}
    data.update(
        guard={k:guard[k] for k in ('n','distinct','summary')},
        latency=latency['summary'],
        natural=read(root/'natural-text.json'),
        impact=read(root/'impact-text.json'),
        rows={k:examples(root,k,scores['summary'][k]) for k in AUTHORED})
    model = root/'training-text.json'
    if model.exists():
        data['modelBytes'] = read(model)['modelBytes']
    for group in scores['groups']:
        for origin in ('large','small'):
            result = data['summary'][group][origin]
            holes = data['natural'][group][origin]['raw']
            if any(result[key]['restored'] != holes.get(key,0) or result[key]['spans'] != holes.get('n',0)
                   for key in LABELS):
                raise ValueError('Natural omission totals disagree in '+group+' / '+origin)
    template = Path(__file__).with_name('review_text.html').read_text('utf8')
    if template.count('__DATA__') != 1:
        raise ValueError('Invalid report template')
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',',':'))
    payload = payload.replace('<','\\u003c').replace('>','\\u003e').replace('&','\\u0026')
    path = root/'review.html'
    path.write_text(template.replace('__DATA__',payload),'utf8')
    print(path, path.stat().st_size, 'bytes')


if __name__=='__main__':
    build(Path(sys.argv[1]))
