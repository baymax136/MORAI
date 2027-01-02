"""Render the release comparison without exporting speech transcripts.

python -B release_view.py <distribution> [work]
The optional benchmark cache enables individual echo examples offline.
"""
from collections import defaultdict
from difflib import SequenceMatcher
from hashlib import sha256
from pathlib import Path
import json
import random
import sys

from review_text import read, letters, distance


def require(condition, message):
    if not condition:
        raise ValueError(message)


def versions(new, previous=None):
    if 'refined' in new:
        names = {'input': 'asr', 'text': 'first', 'text-revision': 'first-revision',
                 'refined': 'text', 'refined-revision': 'text-revision'}
        return {names.get(k, k): v for k, v in new.items()}
    result = dict(new)
    for suffix in ('','-revision'):
        result['first'+suffix] = previous['text'+suffix]
    return result


def groups(new, previous=None):
    return {g:versions(v,previous[g] if previous else None) for g,v in new.items()}


def echo_rows(info, work):
    if not work:
        return []
    fixture = Path(__file__).with_name('echo-new.json').read_bytes().replace(b'\r\n', b'\n')
    require(sha256(fixture).hexdigest()==info['fixture'], 'Echo panel changed')
    author = json.loads(fixture)
    rows = []
    for _, missing, _, prompt in author['gaps']:
        full = prompt.replace('□',missing)
        rows.extend([dict(group=f'gap{len(missing)}',input=prompt.replace('□',''),expected=full),
                     dict(group='intact',input=full,expected=full)])
    rows.extend(dict(group='preserve',input=t,expected=t) for t in author['preserve'])
    random.Random(author['seed']).shuffle(rows)
    ordered = {str(i):row['input'] for i,row in enumerate(rows)}
    digest = sha256(json.dumps(ordered, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
    require(digest==info['inputs'], 'Echo inputs changed')
    for row in rows:
        row['output'] = {'input':row['input']}
    for label,worker in info['workers'].items():
        cache = read(work/f'echo-{label}.json')
        require(cache['inputs']==digest and cache['worker']==worker, 'Echo run mismatch')
        for row,prediction in zip(rows,cache['outputs'],strict=True):
            row['output'][label] = prediction
    return rows


def samples(rows, scores, original=None):
    results, pairs = [], defaultdict(list)
    for i,row in enumerate(rows):
        src,ref,group = row['input'],row['expected'],row['group']
        old = original[i] if original else None
        if old:
            require((src,ref,group)==(old['input'],old['expected'],old['group']), 'Reordered sample')
        outputs = versions(row['output'],old and old['output'])
        require(outputs['asr']==src,'Input mismatch')
        errors = {k:distance(letters(ref),letters(text)) for k,text in outputs.items()}
        spans = {}
        for label,text in dict(outputs,ref=ref).items():
            spans[label] = [[text[a:b],op!='equal'] for op,_,_,a,b in
                            SequenceMatcher(None,src,text,autojunk=False).get_opcodes() if b>a]
        tags = {group,'all'}
        if group!='revision':
            tags.add('dictation')
        if not errors['asr']:
            tags.add('cleanOnly')
        if group in ('semantic','homophone'):
            tags.add('context')
        if group.startswith('gap'):
            tags.add('gap2-8')
            if int(group[3:])>=4:
                tags.add('gap4-8')
        if 'cue' in row:
            tags.add('gap-'+row['cue'])
        item = dict(id=i+1,group=group,tags=sorted(tags),errors=errors,spans=spans)
        if 'resolved' in row:
            item['resolved'] = versions(row['resolved'],old and old['resolved'])
        if 'pair' in row:
            pairs[row['pair']].append(item)
        results.append(item)
    for pair in pairs.values():
        if len(pair)==2:
            a,b = pair
            a['other'],b['other'] = b['id'],a['id']
    for group,runs in scores.items():
        subset = [r for r in results if group in r['tags']]
        for label,score in runs.items():
            errors = [r['errors'][label] for r in subset]
            require((len(errors),sum(errors),errors.count(0))==(score['n'],score['edits'],score['exact']),
                    f'Inconsistent sample total for {group} / {label}')
    return results


def build(root,work=None):
    first = read(root/'scores-text.json')
    final = read(root/'replay-text.json')
    confirm = read(root/'confirm-text.json')
    echo = read(root/'echo-text.json')
    blind = read(root/'replay-blind.json')
    guard = read(root/'guard-text.json')
    require(final['first']==sha256((root/'scores-text.json').read_bytes()).hexdigest(),'First pass mismatch')
    require(blind['release']==final['release'],'Replay version mismatch')
    for key,key2,source in (('engine','engine','refined17.py'),('revision','explicit','explicit_release.py')):
        require(confirm['models']['refined'][key]==echo['workers']['refined'][key2]==final['release'][source],
                'Release code changed')
    require(guard['casesSHA256']==final['guard']['casesSHA256'],'Guard set changed')
    tests = {'confirm':groups(confirm['summary']),
             'echo':groups({'gap2-8':echo['summary']['deleted'],'gap4-8':echo['summary']['long'],
                            'preserve':echo['summary']['preserve'],'intact':echo['summary']['intact'],
                            'cleanOnly':echo['summary']['controls'],
                            **{'gap'+k:v for k,v in echo['byWidth'].items()}}),
             'guard':groups(final['guard']['summary'],guard['summary'])}
    voice = {}
    for group,new in final['summary'].items():
        if group in first['groups']:
            voice[group] = groups(new,first['summary'][group])
        else:
            tests[group] = groups(new,first['summary'][group])
    rows = {'confirm':samples(confirm['rows'],tests['confirm']),
            'blind':samples(blind['rows'],tests['blind'],read(root/'blind-text.json')['rows'])}
    if work:
        rows['echo'] = samples(echo_rows(echo,work),tests['echo'])
    stress = read(root/'stress-text.json')
    require(stress['inputs']==final['stress']['inputs'],'Stress set changed')
    def stress_group(key):
        v = stress['all'][key]
        return dict(asr=v['input'],first=v['text'],text=final['stress']['all'][key],
                    **{'1.7':v['1.7'],'4B':v['4B']})
    data = dict(tests=tests,voice=voice,rows=rows,recordings=first['recordings'],duration=first['duration'],
                stress={k:stress_group(k) for k in ('deleted','intact')},natural=final['natural'],
                echo=echo['n'],paired=confirm['paired'],voicePairs={g:final['paired'][g] for g in voice},
                modelBytes=read(root/'training-text.json')['modelBytes'])
    style = Path(__file__).with_name('review_text.html').read_text('utf8').split('<style>')[1].split('</style>')[0]
    html = Path(__file__).with_suffix('.html').read_text('utf8')
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',',':'))
    encoded = payload.replace('<','\\u003c').replace('>','\\u003e').replace('&','\\u0026')
    target = root/'release.html'
    target.write_text(html.replace('__STYLE__',style).replace('__DATA__',encoded),'utf8')
    print(target,target.stat().st_size,'bytes')


if __name__=='__main__':
    build(*map(Path,sys.argv[1:]))
