"""Rescore the opt-in policy using only cached, identical faithful responses."""
import sys
from pathlib import Path


class Frozen:
    def __init__(self, draft, faithful):
        self.draft=draft
        self.faithful=faithful

    def analyze(self, draft, *, faithful):
        assert faithful and draft==self.draft
        return self.faithful,{}


def main(work,out):
    sys.path[:0]=[str(out),str(out/'model')]
    import dialogue17 as policy
    import bench_text_score as b
    digest=b.digest(Path(policy.__file__))
    assert digest=='db11a579ae8449f93f4b58e758f32d2b1f0b3ac4cabb9aaefac7c40e2ef2af10'
    release=b.read(out/'replay-text.json')
    groups=b.read(out/'scores-text.json')['groups']
    text,audio,meta,summary,edited={},{},{},{},{}
    for p in b.VOICE+b.WRITTEN:
        saved=b.read(work/f'replay-{p}.json')
        modes,info=b.read_panel(work,p,meta)
        assert saved['identity']['inputs']==info['inputs']
        assert saved['identity']['release']==release['release']
        for src,rows in modes.items():
            for row in rows:
                x=row['input']
                y,z=saved['predictions'][x]
                row['output'].update(text=y)
                value,_=policy.revise(Frozen(x,y),x)
                row['output']['text-revision']=value
                row['ms']={}
                if value!=z:
                    edited[p]=edited.get(p,0)+1
        if p in b.VOICE:
            audio[p]=modes
        elif p=='guard':
            guard=b.guard(modes['text'])
        else:
            text[p]=modes['text']
    confirmation=b.read(out/'confirm-text.json')
    text['confirm']=confirmation['rows']
    for row in text['confirm']:
        x=row['input']
        value,_=policy.revise(Frozen(x,row['output']['refined']),x)
        row['output']['text']=row['output']['refined']
        row['output']['text-revision']=value
        row['ms']={}
        if value!=row['output']['refined-revision']:
            edited['confirm']=edited.get('confirm',0)+1
        row.pop('resolved',None)
        row.pop('facts',None)
    for name,rows in text.items():
        summary[name]={part:b.metrics(sub) for part,sub in b.sections(rows).items()}
    for k,names in groups.items():
        summary[k]={src:b.metrics([r for p in names for r in audio[p][src]]) for src in ('small','large')}
    b.save(out/'dialogue-replay.json',dict(policy=digest,changes=edited,guard=guard,summary=summary,
             release=release['release'],confirmation=[r for r in text['confirm'] if r['group']=='revision']))
    print('Changes vs previous opt-in policy',edited)


if __name__=='__main__':
    if not __debug__:
        raise RuntimeError('Enable checks')
    main(*map(Path,sys.argv[1:]))

