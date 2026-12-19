"""Post-evaluation checks. Keep the earlier independent evaluation immutable."""
from pathlib import Path
from types import SimpleNamespace
import sys
from revisionbench17 import load_model, summarize, read, digest, save


def check(output):
    if not __debug__:
        raise RuntimeError('Run with assertions enabled')
    before=read(output/'revisions17.json')
    editor,worker=load_model(SimpleNamespace(root=output,version='1.7'))
    assert all(worker[k]==v for k,v in before['worker']['1.7'].items() if k!='loadMs')
    sys.path.insert(0,str(output.resolve()))
    import revision17
    import recapture17
    from test_audio17 import packet,tone
    for module in (revision17,recapture17):
        file=Path(module.__file__).resolve()
        assert file.parent==output.resolve() and digest(file)==digest(Path(__file__).with_name(file.name))
    report=dict(worker=worker,revision=digest(output/'revision17.py'),original=before['worker']['revision'],
                recapture=digest(output/'recapture17.py'),changed=[],n=0,independent=False)
    for key in ('previousRows','rows','confirmationRows'):
        rows=before[key]
        edits={}
        for i,r in enumerate(rows):
            old=r['output']['1.7-revision']
            new,stats=revision17.revise(editor,r['input'])
            assert not any(v for k,v in stats.items() if k.lower().endswith('fallback'))
            edits[str(i)]=new
            report['n']+=1
            if old!=new:
                report['changed'].append(dict(suite=key,input=r['input'],before=old,after=new))
                assert new==r['expected']
        report[key]=summarize(rows,{'release':edits})
    assert report['n']==156
    assert revision17.resolve('到站提醒设在十点一刻，说错了，十点半，提醒两次。')=='到站提醒设在十点半，提醒两次。'
    x='我们准备去博参观'
    y='我们准备去博物馆参观'
    pcm=tone(3200)
    part=dict(text=x,start=0,end=3200,truncated=True,loss='internal')
    ok=packet(pcm,[y,y])
    def restore(segment=part,raw=pcm,views=ok,terms=()):
        return recapture17.recover(x,x,segment,raw,views,terms)
    assert restore()==y
    assert restore(dict(part,truncated=False))==x
    assert restore(dict(part,loss='unknown'))==x
    assert restore(raw=pcm[::-1])==x
    assert restore(raw=bytes(len(pcm)),views=packet(bytes(len(pcm)),[y,y]))==x
    assert restore(terms=['博参观'])==x
    assert restore(views=packet(pcm,[y,x]))==x
    for word in ('不要','三点','密码','123','应该','王先生'):
        z=x.replace('去','去'+word)
        assert restore(views=packet(pcm,[z,z]))==x,word
    assert recapture17.consensus_draft(x,part,pcm,ok)==y
    assert recapture17.consensus_draft(x,part,pcm[::-1],ok)==x
    assert recapture17.consensus_draft(x,part,pcm,packet(pcm,[y,x]))==x
    print(report['n'],report['changed'])
    save(output/'final-revision.json',report)


if __name__=='__main__':
    check(Path(sys.argv[1]))
