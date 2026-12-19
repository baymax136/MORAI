"""Release results on panels used for error analysis. Only publish aggregate speech data."""
from pathlib import Path
import sys


def run(work, old, out, speed):
    sys.path[:0] = [str(out), str(out/'model')]
    import refined17, explicit_release, text17
    from refined17 import Editor, revise
    import bench_text_score as b
    from bench_text import infer, digest, fingerprint
    import stress_text as stress

    release = {p.name:digest(p) for p in map(lambda module: Path(module.__file__),
                                            (refined17, explicit_release, text17))}
    assert release['refined17.py']=='94a5078e2441febd588a1bc1400621a1d050258b1ed7705634ccd0e30de516fa'
    assert release['explicit_release.py']=='79f7a6683210697585da07583bae61c34bf0802dfbeed0d3cf007016f6807e03'
    first = b.read(out/'scores-text.json')
    b.validate_models(old, out, first['models'])
    editor = Editor(out/'model', threads=4, backend='cuda')
    editor.warm()
    editor.semantic.load()
    editor.analyze('帮我查一下明天的车票。')
    assert editor.semantic.provider.device == 'cuda'
    meta, cache, audio, summary, paired, natural, changes = {}, {}, {}, {}, {}, {}, {}
    def predict(x):
        if x not in cache:
            result, _, _ = infer(editor, revise, x)
            cache[x] = [result['text'], result['revision']]
        return cache[x]

    for p in dict.fromkeys(('blind',) + b.EXTRA + b.OLD + b.WRITTEN):
        modes, info = b.read_panel(work, p, meta)
        assert all(v == first['inputs'][p][k] for k, v in info.items())
        target = work/('replay-'+p+'.json')
        ident = dict(inputs=info['inputs'], release=release, checkpoint=editor.config['checkpoint'])
        if target.exists():
            saved = b.read(target)
            assert saved['identity'] == ident
            cache.update(saved['predictions'])
        if speed:
            assert p == 'blind'
            results = [infer(editor, revise, r['input'])[0] for r in modes['text']]
            different = sum([res['text'],res['revision']] != cache[r['input']]
                            for res,r in zip(results,modes['text'],strict=True))
            speedinfo = dict(**b.timing(r['ms'] for r in results),changedOutputs=different)
            print(speedinfo,flush=True)
            b.save(out/'speed-release.json',dict(identity=ident,summary=speedinfo))
            return
        for src, rows in modes.items():
            for r in rows:
                r['output']['text'], r['output']['text-revision'] = predict(r['input'])
                r['ms'] = {}
        b.save(target,dict(identity=ident,predictions={r['input']:predict(r['input'])
                           for rows in modes.values() for r in rows}))
        if p == 'guard':
            guard = b.guard(modes['text'])
        elif p in b.WRITTEN:
            sections = b.sections(modes['text'])
            summary[p] = {k:b.metrics(v) for k,v in sections.items()}
            paired[p] = {k:b.intervals(v) for k,v in sections.items()
                         if k in ('all','dictation','gap2-8','context','revision','preserve')}
            if p=='blind':
                b.save(out/'replay-blind.json',dict(release=release,rows=modes['text']))
        else:
            for a,c in zip(modes['small'],modes['large'],strict=True):
                a['other'],c['other'] = c['input'],a['input']
            audio[p] = modes
        print(p,len(cache),flush=True)
    assert meta == first['models']
    cases,spec = stress.cases(work,old)
    original = b.read(out/'stress-text.json')
    assert fingerprint([r['input'] for r in cases]) == original['inputs']
    for row in cases:
        row.update(output={'text':predict(row['input'])[0]},ms={})
    def trial(rows):
        return {key:b.measure([r for r in rows if (r['group']=='intact')==(key=='intact')],'text')
                for key in ('deleted','intact')}
    artificial = dict(inputs=original['inputs'],all=trial(cases),
                      byWidth={n:trial([r for r in cases if r['width']==n]) for n in stress.WIDTHS})
    for group,names in first['groups'].items():
        subset = {src:[row for name in names for row in audio[name][src]] for src in ('small','large')}
        summary[group] = {src:b.metrics(rows) for src,rows in subset.items()}
        paired[group] = {src:b.intervals(rows) for src,rows in subset.items()}
        natural[group] = {src:dict(raw=b.natural(rows,b.letters),normalized=b.natural(rows,b.neutral))
                          for src,rows in subset.items()}
        changes[group] = {src:{v:b.impact(rows,v) for v in b.LABELS if v!='asr'} for src,rows in subset.items()}
        print(group,{s:[r[v]['edits'] for v in ('asr','1.7','text','4B')] for s,r in summary[group].items()},flush=True)
    b.save(out/'replay-text.json',dict(first=digest(out/'scores-text.json'),release=release,summary=summary,
           paired=paired,guard=guard,natural=natural,impact=changes,stress=artificial,uniqueInputs=len(cache)))


if __name__ == '__main__':
    if not __debug__:
        raise RuntimeError('Enable integrity checks')
    run(*map(Path,sys.argv[1:4]),'--speed' in sys.argv[4:])

