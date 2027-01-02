"""Build a private, offline comparison page. Do not publish the personal texts."""
from pathlib import Path
import json
import statistics
from math import ceil
import re
import sys
from hashlib import sha256

HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from compare import build_id,digest,SRC


def read(p):
    return json.loads(p.read_text('utf-8-sig'))


def stats(values):
    x=sorted(values)
    assert x and x[0]>=0
    return dict(n=len(x),p50=statistics.median(x),p95=x[ceil(.95*len(x))-1],max=max(x))


def records(work,tag):
    lines=[json.loads(s) for s in (work/(tag+'.log')).read_text('utf-8-sig').splitlines()]
    assert lines[0]['event']=='ready' and lines[0]['asr']=='Vulkan0' and lines[0]['llm'] and lines[0]['vad']
    assert not (work/(tag+'.err')).read_text('utf-8-sig').strip()
    cases={}
    for v in lines[1:]:
        assert v['event']=='done' and v['case'] not in cases and v['draft'] and v['text']
        cases[v['case']]=v
    return lines[0],cases


def reference(root):
    page=(root/'morai-polish-reference/2026-12-20/index.html').read_text('utf-8-sig')
    data=json.loads(re.search(r'(?s)<script id="data" type="application/json">(.*?)</script>',page)[1])
    versions={x['key']:x['txt'] for x in data['rows'] if x['key'] in ('wx1','wx2')}
    assert versions.keys()=={'wx1','wx2'}
    return versions


def signature(row):
    # Timings vary between runs. Any change to what was actually judged,
    # including the input sound, invalidates the old grade.
    fields=('id','check','source','pcm','draft','voice','sayit','wechat','wx2','mode')
    return digest(json.dumps([row[key] for key in fields],ensure_ascii=False,separators=(',',':')))


def rows(work,root,labels,builds):
    ready,live=records(work,'final')
    _,hold=records(work,'held')
    _,blind=records(work,'independent')
    cases={**live,**hold,**blind}
    expected={'R01':dict(type='产品评审',check='下周三下午 2:30，5 楼 3 号。小陈演示，小林记录。RTX 4080 与说吧 4B 对比。120 段中 20 段只验收，禁止调模型。内部群可立即发，客户等本人确认。')}
    for key in ('scenarios','holdout','independent'):
        for q in read(HERE/(key+'.json')):expected[q['id']]=q
    assert expected.keys()==cases.keys()==labels.keys()
    assert len(live)==21 and len(hold)==12 and len(blind)==16
    baselines={}
    for name in ('rival','hold-rival','independent-rival'):
        data=read(work/(name+'.json'))
        assert data['tag']==builds['sayit']
        baselines.update(data['cases'])
    assert baselines.keys()==cases.keys()
    wx=read(work/'wechat.json')
    assert set(wx)=={k for k in expected if k.startswith('S')}
    versions=reference(root)
    wx['R01']=dict(text=versions['wx1'],second=versions['wx2'],ms=None)
    inputs={}
    for name in ('inputs','holdout','independent'):
        for r in read(work/(name+'.json')):
            assert r['sha256']==sha256((work/(r['id']+'.pcm')).read_bytes()).hexdigest()
            inputs[r['id']]=r
    assert inputs.keys()==cases.keys()
    cards=[]
    for key,q in expected.items():
        own,other=cases[key],baselines[key]
        assert other['mode']=='sayit' and other['source']==digest(own['draft']) and other['text']
        assert own['audioMs']==inputs[key]['ms']
        if key in live:
            assert 0<own['firstMs']<=own['sentMs']+1000 and own['sentMs']==own['audioMs']
        grade,note,stamp=labels[key]
        assert len(grade)==(3 if key in wx else 2) and set(grade)<=set('ABC')
        out=dict(id=key,type=q['type'],check=q['check'],source=q.get('source',''),
                 pcm=inputs[key]['sha256'],ms=own['audioMs'],draft=own['draft'],mode=own['mode'],
                 reason=own.get('reason',''),acoustic=own.get('acoustic',''),
                 voice=own['text'],sayit=other['text'],wechat=wx[key]['text'] if key in wx else '',
                 wx2=wx[key].get('second','') if key in wx else '',
                 grade=grade,note=note,firstMs=own['firstMs'],uiMs=own['uiMs'],
                 updates=len(own['draftUpdates']),editMs=own['editMs'],asrMs=own['asrMs'],
                 sayMs=other['editMs'],wxMs=wx[key]['ms'] if key in wx else None)
        if stamp!=signature(out):
            raise ValueError('Changed evidence, review the grade again for '+key)
        cards.append(out)
    synth=[r for r in cards if r['id'].startswith('S')]
    timed=[r for r in synth if r['wxMs'] is not None]
    assert len(synth)==20 and len(timed)==16
    lag={k:stats([r[k] for r in synth]) for k in ('firstMs','uiMs','asrMs','editMs','sayMs')}
    lag['wechat']=stats([r['wxMs'] for r in timed])
    lag['paired']=stats([r['uiMs'] for r in timed])
    lag['matched']=[r['id'] for r in timed]
    lag['readyMs']=ready['ms']
    lag['auto']=[]
    measured=read(work/'endpoints.json')
    assert set(measured['cases'])==set(cases)
    lag['vad']=measured['groups']
    small={'S01','R01','S05','S16'}
    for seconds,name in ((1.2,'quick'),(2.3,'autofinal'),(2.3,'autoMore'),(3.5,'patient')):
        _,samples=records(work,name)
        assert set(samples)==(set(live)-small if name=='autoMore' else small)
        for key,v in samples.items():
            assert 0<v['endpointMs']<=v['sentMs'] and v['audioMs']==v['sentMs']
            detector=measured['cases'][key]
            edge=detector['settings'][str(round(seconds*1000))]
            assert edge['stop']==v['endpointMs'],(key,name,edge,v['endpointMs'])
            lag['auto'].append(dict(seconds=seconds,id=key,endpoint=v['endpointMs'],ui=v['uiMs'],
                last=detector['last'],late=edge['late'],wait=v['elapsedMs']-detector['last'],
                input=v['sentMs'],prefetch=v.get('prefetched',False),total=v['elapsedMs'],
                same=v['text']==live[key]['text'],first=v['firstMs'],
                text=v['text'] if v['text']!=live[key]['text'] else ''))
    standard=[x for x in lag['auto'] if x['seconds']==2.3 and x['id'].startswith('S')]
    assert len(standard)==20
    complete=[x for x in standard if not x['late']]
    lag['standard']={k:stats([v[k] for v in complete]) for k in ('ui','wait')}
    lag['standard'].update(n=len(standard),unchanged=sum(x['same'] for x in standard),
                           early=len(standard)-len(complete),prefetch=sum(x['prefetch'] for x in standard))
    if (work/'instant.log').is_file():
        _,short=records(work,'instant')
        actual=short['R01']
        detected=measured['cases']['R01']['last']
        cutoff=100*ceil((detected+250)/100)
        assert set(short)=={'R01'} and actual['sentMs']==actual['audioMs']==cutoff
        assert (work/'instant/R01.pcm').read_bytes()==(work/'R01.pcm').read_bytes()[:cutoff*32]
        lag['instant']=dict(input=cutoff,ui=actual['uiMs'],wait=actual['elapsedMs']-detected,
                            same=actual['text']==live['R01']['text'],draftSame=actual['draft']==live['R01']['draft'])
    return cards,lag


def collect(work,root):
    quality=read(work/'quality.json')
    builds={t:build_id(t) for t in ('voice','sayit')}
    assert builds==quality['builds']
    assert all(all(r['match'].values()) for r in quality['history'].values())
    install=root/'morai-voice-30'
    manifest=read(install/'version.json')
    for f in manifest['files']:
        installed=install/f['path']
        assert sha256(installed.read_bytes()).hexdigest()==f['sha256']
        if installed.suffix=='.py' and installed.parent==install:
            assert (SRC/f['path']).read_bytes()==installed.read_bytes()
    words={}
    for prefix,key in (('','round20'),('-legacy','legacy')):
        pair={t:read(work/(t+prefix+'-words.json')) for t in builds}
        for t in pair:assert pair[t]['tag']==builds[t]
        assert pair['voice']['inputs']==pair['sayit']['inputs']
        words[key]=pair
    labels=read(HERE/'assessment.json')
    cards,lag=rows(work,root,labels,builds)
    for key,levels in lag['vad'].items():
        assert set(levels)=={'1200','2300','3500'}
        for v in levels.values():assert v['n']==quality['groups'][key]['raw']['n']
    counts={}
    for letter in 'RSHX':
        examples=[v for v in cards if v['id'][0]==letter]
        counts[letter]={engine:{g:sum(e['grade'][i]==g for e in examples) for g in 'ABC'}
            for i,engine in enumerate(('voice','sayit','wechat')[:len(examples[0]['grade'])])}
    return dict(quality=quality,words=words,cards=cards,counts=counts,lag=lag,
                evidence={x['id']:signature(x) for x in cards},
                version=manifest['version'],files=sum(t['bytes'] for t in manifest['files']))


def build(work,root,destination,original=None):
    data=collect(work,root)
    if original is not None:
        local=original.resolve(strict=True)
        if local.drive.startswith('\\\\') or local.suffix.lower()!='.wav':
            raise ValueError('Only a local WAV may be linked')
        inputs=read(work/'inputs.json')
        match=[i for i in inputs if i['id']=='R01']
        if len(match)!=1 or sha256(local.read_bytes()).hexdigest()!=match[0]['wav']:
            raise ValueError('The original recording does not match R01')
        data['recording']=local.as_uri()
    assert destination.resolve()==(root/'morai-voice-30/evaluation').resolve()
    destination.mkdir(exist_ok=True)
    summary={k:v for k,v in data.items() if k not in ('cards','recording')}
    summary['cards']=[{k:r[k] for k in ('id','pcm','grade','ms','firstMs','uiMs','editMs','sayMs','wxMs','mode')} for r in data['cards']]
    summary['lag']={**data['lag'],'auto':[
        {k:v for k,v in r.items() if k!='text'} for r in data['lag']['auto']]}
    (destination/'metrics.json').write_text(json.dumps(summary,indent=2,ensure_ascii=False),'utf8')
    raw=json.dumps(data,separators=(',',':'),ensure_ascii=False).replace('<','\\u003c').replace('&','\\u0026')
    page=(HERE/'results.html').read_text('utf8')
    assert page.count('@@JSON@@')==1
    (destination/'index.html').write_text(page.replace('@@JSON@@',raw),'utf8')
    print(json.dumps(data['counts']))
    print(json.dumps({k:v for k,v in data['lag'].items() if k!='auto'}))


if __name__=='__main__':
    work,root=map(Path,sys.argv[1:3])
    build(work,root,root/'morai-voice-30/evaluation',Path(sys.argv[3]) if len(sys.argv)>3 else None)
