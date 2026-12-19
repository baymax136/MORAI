"""Replay optional post-freeze recapture, compare with the original frozen runs."""
import sys
from pathlib import Path

from bench17 import load, pcm_for, digest
from score17 import evaluated, summaries, paired, save
from recapture17 import analyze,consensus_draft
from seventeenth import Editor


def run(work,output):
    editor=Editor(output/'model',threads=3,backend='cuda')
    info={}
    groups={}
    for panel in ['read16','session16','session17','read17','mixed17']:
        data,_=evaluated(work,panel,info)
        _,refs,events=load(work,panel,'audio')
        rows=groups[panel]=[]
        for rec,ev,row,shared in zip(refs,events,data['loss'],data['loss-shared'],strict=True):
            x=row['input']
            pcm=pcm_for(work/panel,rec,ev)
            part=dict(text=x,start=0,end=len(pcm)/32,loss=row['condition'],truncated=True)
            assert consensus_draft(x,part,pcm,ev['views'])==shared['output']['consensus']
            text,stats=analyze(editor,x,part,pcm,ev['views'])
            if any(v and k.lower().endswith('fallback') for k,v in stats.items()):
                raise RuntimeError('Unsuccessful review')
            if 'recaptured' not in stats:
                assert text==row['output']['1.7+marked']
            results={k:row['output'][k] for k in ('asr','1.6+marked','1.7+marked')}
            results.update({'consensus':shared['output']['consensus'],'4B-shared':shared['output']['4B'],'additional':text})
            rows.append(dict(row,output=results,ms={}))
    groups['legacy']=groups['read16']+groups['session16']
    groups['fresh']=groups['read17']+groups['session17']
    groups['all']=groups['legacy']+groups['fresh']
    for k in ['tail','internal']:
        groups[k]=[r for r in groups['all'] if r['condition']==k]
    report=dict(worker=info['1.7'],extension=digest(Path(__file__).with_name('recapture17.py')),
                summary={k:summaries(v) for k,v in groups.items()},
                paired={k:paired(v,'additional','1.7+marked') for k,v in groups.items()})
    save(output/'dropout17.json',report)
    print(report['summary']['all'])


if __name__=='__main__':
    run(*map(Path,sys.argv[1:]))

