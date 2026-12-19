"""Controlled substitution challenge. Use existing clean synthetic audio, replace the input
with its manually corrupted counterpart and keep the independently decoded speech variants.
This test is not ordinary ASR and must not be pooled with ordinary dictation.
"""
from pathlib import Path
import json,sys
from collections import Counter
from bench13 import rows,read,metrics,key
from lexicon12 import ENTRIES
from thirteenth import Editor
from twelfth import Editor as Old

def seen(x,y,pairs):
    # Count exact substitution directions, not individual matching glyphs.
    for word,other in pairs:
        if word and word in x and x.replace(word,other,1)==y:
            return True
    return False

def evaluate(work,parent,root):
    speech=rows(work,'voice')
    text=read(root/'text.json')
    e=Editor(root/'model')
    old=Old(parent/'model')
    legacy=[(e.source,e.target) for e in ENTRIES]+old.terms
    directions=set(tuple(p) for f in ['directions','context-directions'] for p in read(work/(f+'.json')))
    history=read(root/'training.json')
    assert text['model']==history['sha256']==e.config['checkpoint']
    cases=[]
    stats=Counter()
    for i,(draft,audio) in enumerate(zip(text['rows'],speech,strict=True)):
        if 32<=i<48:continue
        # The "speak" label only verifies the input data in this evaluator.
        # It is never sent to the hypothesis generator or the editor.
        x=draft['input']
        target=draft['expected']
        assert audio['speak']==target
        segment=[dict(audio['segments'][0],text=x)]
        pcm=audio['path'].read_bytes()
        results={'asr':x,'4B':draft['output']['4B']}
        for label,editor,views in [('1.2',old,None),('base',e,None),('1.3',e,audio['reviews'])]:
            v,trace=editor.analyze(x,segments=segment,pcm=pcm,reviews=views)
            assert not trace.get('badTiming') and not trace.get('proposalFallback') and not trace.get('fallback')
            results[label]=v
        stats.update(trace)
        group='保留原文' if i>=48 else '人为错词'
        legacy_hit=i<32 and seen(x,target,legacy)
        training_hit=i<32 and seen(x,target,directions)
        cases.append(dict(id=i+1,group=group,suite='control',input=x,expected=target,output=results,
                          legacy=legacy_hit,direction=training_hit,stats=trace,sound=audio['audio'],
                          exact={k:key(z)==key(target) for k,z in results.items()}))
    summary={}
    for tag,data in [('人为错词',cases[:32]),('原样对照',cases[32:]),
             ('未见方向',[r for r in cases[:32] if not r['legacy'] and not r['direction']])]:
        if not data:continue
        summary[tag]={k:metrics(data,k,key) for k in cases[0]['output']}
    data=dict(model=text['model'],summary=summary,trace=stats,rows=cases)
    (root/'controlled.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
    print({k:{n:z['exact'] for n,z in v.items()} for k,v in summary.items()},stats,flush=True)

if __name__=='__main__':
    evaluate(*map(Path,sys.argv[1:]))
