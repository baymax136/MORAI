"""Build a single offline review from release metrics and authored text only."""
from difflib import SequenceMatcher
import json
from pathlib import Path
import re
import sys
import unicodedata


def read(path):
    return json.loads(path.read_text('utf8'))


def letters(value):
    return re.sub(r'[\W_]+', '', unicodedata.normalize('NFKC', value).casefold())


def distance(a, b):
    prev = list(range(len(b)+1))
    for i, left in enumerate(a, 1):
        cur = [i]
        for j, right in enumerate(b, 1):
            cur.append(min(prev[j]+1, cur[-1]+1, prev[j-1]+(left != right)))
        prev = cur
    return prev[-1]


def example(row, index, intent):
    src, ref = row['input'], row['expected']
    outputs = {**row['output'], 'asr': src}
    # Only authored inputs are eligible for this section. The speech results
    # remain aggregate-only even if the scorer later adds per-recording rows.
    blocks = {}
    for key, text in {**outputs, 'ref': ref}.items():
        blocks[key] = [[text[a:b], int(tag != 'equal')]
                       for tag, _, _, a, b in SequenceMatcher(None,src,text,autojunk=False).get_opcodes()
                       if a < b]
    details = ({k: row[k] for k in ('facts','resolved')} if intent else
               dict(errors={k: distance(letters(ref), letters(v)) for k,v in outputs.items()}))
    return dict(id=index, group=row['group'], blocks=blocks, **details)


def build(root):
    scores = read(root/'scores17.json')
    model = read(root/'training.json')
    data = {k:scores[k] for k in ('summary','paired','duration','recordings')}
    data['model'] = {k:model[k] for k in ('modelBytes','limit')}
    if (root/'dropout17.json').is_file() and (root/'revisions17.json').is_file():
        # Keep post-freeze work separate. Use only the independent confirmation
        # round, never the original calibration cases or subsequent fixes.
        dropout = read(root/'dropout17.json')
        dropped = dropout['summary']['all']
        confirmed = read(root/'revisions17.json')['confirmation']
        baseline = dropped['1.7+marked']
        if any(baseline[k] != scores['summary']['all']['loss']['1.7+marked'][k]
               for k in ('n','spans','restored','falseInsertions')):
            raise ValueError('Inconsistent dropout baseline')
        data['experiments'] = dict(
            dropout={k:{f:dropped[k][f] for f in ('n','spans','restored','falseInsertions')}
                     for k in ('1.7+marked','additional')},
            revision={g:{k:{f:confirmed[g][k][f] for f in ('exact','n')}
                         for k in ('1.7-revision','4B')} for g in ('revision','preserve')})
        if (root/'holdout17.json').is_file():
            holdout = read(root/'holdout17.json')
            if holdout['lock']['policy'] != dropout['extension']:
                raise ValueError('Independent review used a different recovery policy')
            data['experiments']['holdout'] = {
                k:{f:holdout['summary'][k][f] for f in ('n','spans','restored','longSpans','longRestored')}
                for k in ('1.6+marked','1.7+marked','additional')}
    cases = data['cases'] = {}
    for group in ('challenge17','challenge16','intent17'):
        file = root/(group+'.json')
        if group != 'challenge17' and not file.exists():
            continue
        doc = read(file)
        cases[group] = rows = [example(r,i,group=='intent17') for i,r in enumerate(doc['rows'],1)]
        summary = doc['summary']
        if group != 'intent17' and summary != data['summary'][group]:
            raise ValueError('Inconsistent text summary for '+group)
        for label, values in summary['all'].items():
            if group == 'intent17':
                valid = all(sum(int(r[k][label]) for r in rows) == values[k] for k in ('facts','resolved'))
            else:
                valid = sum(r['errors'][label] for r in rows) == values['edits']
            if len(rows) != values['n'] or not valid:
                raise ValueError('Inconsistent authored examples for '+group+' '+label)
        data['summary'][group] = summary
    payload = json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False)
    payload = payload.replace('&','\\u0026').replace('<','\\u003c').replace('>','\\u003e')
    template = Path(__file__).with_name('review.html')
    output = root/'review.html'
    page = template.read_text('utf8')
    if output.resolve() == template.resolve() or page.count('__DATA__') != 1:
        raise ValueError('Invalid review template or output path')
    output.write_text(page.replace('__DATA__',payload),'utf8')
    print(output, output.stat().st_size, 'bytes')


if __name__ == '__main__':
    build(Path(sys.argv[1]))
