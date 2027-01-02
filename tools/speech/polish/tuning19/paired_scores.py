"""Version-bound, paired replay and summaries. Audio inputs are never dropped."""
from pathlib import Path
from collections import Counter
import argparse
import sys
from types import SimpleNamespace
import numpy as np

HERE=Path(__file__).resolve().parent
sys.path.append(str(HERE))
from protocol import D, NAMES, VERSION, LOCK, checked
import ears as listening
import judging as recent_notes
import check_trial as recent
import evaluate as recent_scores
import lock_trial as desktop
import metrics as fifth
from field19 import load, digest, fingerprint, letters, data
from clustercheck19 import SEED,REPEATS,group_data,draw
from heldscore19 import combined
from score17 import align,exact_span
from score19 import paired_data
from trialgate19 import once
from bench19 import runtime,start
import voice_metrics as prior
import styles19
import numerals


def versions(w,root,tag):
    seal=checked(w,root)
    assert tag in (VERSION,D['base'])
    auth=seal if tag==VERSION else load(w/recent.LOCK)
    origin=load(w/'shipLock19.json')
    origin.update(files=auth['files'],model=auth['model'])
    if tag==VERSION:
        assert origin['evaluators']['bench19.py']==digest(HERE.parent/'v19'/'bench19.py')
        assert seal['code']['native_replay19.py']==digest(HERE/'native_replay19.py')
        origin['evaluators']['bench19.py']=seal['code']['native_replay19.py']
    return seal,origin


def modes(w,root,tag,names):
    """Test the same APIs used in the desktop client, including prior audio flags."""
    import torch
    seal,spec=versions(w,root,tag)
    model=root if tag==VERSION else w/'desk2126'
    assert runtime(model)==spec['files']
    torch.cuda.set_per_process_memory_fraction(.16)
    editor,audio=start(model)
    import polish19
    assert editor.config['checkpoint']==spec['model']
    for k in names:
        rows,info=paired_data(w,tag,k)
        assert info['files']==spec['files'] and info['model']==spec['model']
        assert info['script']==spec['evaluators']['bench19.py']
        if k in NAMES:
            for key in ('inputs','observations','audio','labels','n'):
                assert info[key]==seal['audio'][k][key]
        if tag==VERSION:
            values=[]
            for r in rows:
                x=r['output']['auto']
                y,meta=polish19.revise(editor,x,audit=r['audit'])
                assert not any(v and 'fallback'in k.lower() for k,v in meta.items())
                values.append(y if audio.allow_revision(r['audit'],meta) else x)
            assert info['predictions']['auto']==fingerprint([r['output']['auto'] for r in rows])
            packet=dict(audio=info['audio'],prompt=info['inputs'],source=info['predictions']['auto'],
                        script=digest(Path(__file__)),checkpoint=editor.config['checkpoint'],model=runtime(model),
                        outputs=fingerprint(values),items=values)
            once(w/'oral'/tag/(k+'.json'),packet)
        readable,_=styles19.fresh(editor,SimpleNamespace(model=model),rows,info)
        once(w/'oral'/(tag+'-readable')/(k+'.json'),readable)
        print(tag,k,len(rows),readable['outputs'],flush=True)
    assert runtime(model)==spec['files']


def verify_modes(w,tag,name,info,spec):
    systems={}
    evidence={}
    for key,folder,arm,script in [('1.8-explicit','prior','1.8','voice19.py'),
            ('explicit',tag,'auto','voice19.py'),('readable',tag+'-readable','auto','styles19.py')]:
        item=load(w/'oral'/folder/(name+'.json'))
        values=item.pop('items')
        assert len(values)==info['n'] and fingerprint(values)==item['outputs']
        token=(digest(Path(__file__)) if key=='explicit' and tag==VERSION else spec['evaluators'][script])
        assert token==item['script']
        assert item['source']==info['predictions'][arm]
        assert item['audio']==info['audio'] and item['prompt']==info['inputs']
        if arm=='auto':
            assert item['checkpoint']==spec['model'] and item['model']==spec['files']
        else:
            assert item['checkpoint']==load(w/'proof1293.json')['inputs']['previous']
        systems[key]=values
        evidence[key]=item
    return systems,evidence


def hearing(w,cases,parts):
    study=load(w/'tuned-ears.json')
    labels=load(w/'tuned-heard.json')
    assert study['order']==labels['order']
    sets={}
    for entry,code in zip(study['items'],labels['flags'],strict=True):
        name=entry['panel']
        row=cases[name][entry['row']]
        ref=letters(row['expected'])
        a,b=entry['interval']
        trace=row['audit']
        numeric=numerals.overlaps(numerals.segments(row['expected'],row['input']),a,b)
        visible=bool(trace.get('reviewMs') or trace.get('timeMarked'))
        for part,panels in parts.items():
            if name not in panels:continue
            target=sets.setdefault(part,{}).setdefault(entry['role'],{})
            for key in ('all','literal','placed','strict','strictNonNumeric'):
                if key=='strictNonNumeric':
                    if not code['strict'] or numeric:continue
                elif key!='all' and not code[key]:continue
                c=target.setdefault(key,Counter())
                c.update(n=1,trigger=int(bool(trace.get('possibleMulti'))),visible=int(visible),
                         manualShown=int(bool(trace.get('manual')) and visible))
                for arm,prediction in row['output'].items():
                    c[arm]+=int(exact_span(align(ref,letters(prediction))[1],a,b))
    return dict(groups=sets,manifest=digest(w/'tuned-ears.json'),notes=digest(w/'tuned-words.json'),
                bindings=digest(w/'tuned-heard.json'),assistantOnly=True)


def summarize(w,parts,groups):
    """Pool a meeting before resampling, even when it supplies several panels."""
    out={}
    rng=np.random.default_rng(SEED)
    for key,panels in parts.items():
        ids=[dict(code=v['session'])for k in panels for v in data(w,k)]
        vec=[v for k in panels for v in groups[k]['vector']]
        matrix,labels=group_data(ids,vec)
        assert len(matrix)==len({v['code']for v in ids})
        labels['unit']='AliMeeting session' if panels==[D['diagnostic']] else 'SpeechIO subset and speaker field'
        info=prior.summarize(key,panels,groups)
        group=combined([(matrix,draw(matrix,rng),labels)])
        assert group['values']['n']==len(vec)==info['metrics']['auto']['n']
        assert group['values']['netCharacters']==info['metrics']['auto']['net']
        info['grouped']=group
        info['risk']=prior.merge([groups[k]['risk']for k in panels])
        counts=Counter()
        for k in panels:counts.update(groups[k]['notation'])
        info['notation']=dict(counts)
        out[key]=info
    return out


def report(w,root,tag,codes,source):
    seal,spec=versions(w,root,tag)
    prior.numerals.verify()
    proof=load(w/'proof1293.json')
    archive=source=='development'
    if archive:
        from intents import verify
        book=load(w/'advance-lock.json')
        notes=verify(w,book,codes)
        names,design=prior.NAMES,prior.D
    elif source=='desktop':
        import listening as prev
        assert codes==recent.D['ratings'] and digest(w/desktop.LOCK)==recent.D['previous']
        book=load(w/desktop.LOCK)
        notes=prev.verify(w,codes)
        names,design=desktop.NAMES,desktop.D
    elif source=='rooms':
        assert codes==D['ratings'] and digest(w/recent.LOCK)==D['previous']
        book=load(w/recent.LOCK)
        notes=recent_notes.verify(w,codes)
        names,design=recent.NAMES,recent.D
    else:
        book=seal
        notes=listening.verify(w,codes)
        names,design=NAMES,D
    rng=np.random.default_rng(SEED)
    cases,meta,groups={},{},{}
    original=prior.NAMES
    try:
        prior.NAMES=names
        for name in names:
            rows,info,limited=prior.fresh(w,tag,name,book,spec,proof)
            groups[name]=prior.group(w,name,rows,limited,rng)
            groups[name]['notation']=numerals.report(rows)
            cases[name],meta[name]=rows,info
            if name==design['diagnostic']:
                values,modes=verify_modes(w,tag,name,info,spec)
                turns=prior.compare(rows,data(w,name),notes,listening.outcome,values)
                turns['stages']=fingerprint(modes)
            print('checked',tag,name,len(rows),len(limited),flush=True)
    finally:
        prior.NAMES=original
    if archive:
        panels=prior.summaries(groups)
        ears=prior.ears(w,cases)
    else:
        parts={k:[k] for k in names}
        parts.update(primary=design['primary'])
        if source=='desktop':
            parts.update(supplement=design['supplement'],all=list(names))
            panels=fifth.summarize(w,parts,groups)
            ears=fifth.hearing(w,cases,parts)
        elif source=='rooms':
            panels=recent_scores.summarize(w,parts,groups)
            ears=recent_scores.hearing(w,cases,parts)
        else:
            panels=summarize(w,parts,groups)
            ears=hearing(w,cases,parts)
    return dict(version=tag,script=digest(Path(__file__)),lock=digest(w/LOCK),files=spec['files'],
                sources=meta,panels=panels,ears=ears,labels=codes,turns=turns,seed=SEED,
                repeats=REPEATS,stratifiedByPanel=archive,development=source!='new')


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('work',type=Path)
    p.add_argument('model',type=Path)
    p.add_argument('version',choices=(D['base'],VERSION))
    sub=p.add_subparsers(dest='task',required=True)
    sub.add_parser('modes').add_argument('panels',nargs='+')
    for key in ('new','rooms','desktop','development'):
        q=sub.add_parser(key)
        q.add_argument('labels')
        q.add_argument('output',type=Path)
    h=sub.add_parser('older')
    h.add_argument('condition')
    h.add_argument('out',type=Path)
    a=p.parse_args()
    if a.task=='modes':
        modes(a.work,a.model,a.version,a.panels)
    elif a.task=='older':
        import legacy
        assert a.version==VERSION and a.condition in legacy.TASKS
        # Run the inherited panel checks with the update's two binding functions.
        legacy.VERSION,legacy.LOCK=VERSION,LOCK
        legacy.versions,legacy.verify_modes=versions,verify_modes
        a.task=a.condition
        a.root=a.model
        value=legacy.replay(a)
        value['wrapper']=digest(Path(__file__))
        once(a.out,value)
        print(a.condition,digest(a.out))
    else:
        once(a.output,report(a.work,a.model,a.version,a.labels,a.task))
