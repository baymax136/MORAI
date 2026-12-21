"""Collect aggregate evidence, versioned runtime archive and a source overlay.
No utterance, waveform, per-clip transcript, cache, or worker is copied.
"""
import sys,json,hashlib,re,html,zipfile
from pathlib import Path
HERE=Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
from field19 import digest,load,save,fingerprint
from audio_eval import identity
from score20 import COHORTS
w,root,parent=map(Path,sys.argv[1:4])
ev=root/'evaluation'
ev.mkdir(exist_ok=True)

def markdown(s):
    s=html.escape(s)
    s=re.sub(r'\*\*(.*?)\*\*',r'<b>\1</b>',s)
    s=re.sub(r'\[(.*?)\]\((REPRODUCE.md)\)',r'<a href="\2">\1</a>',s)
    return s

def render():
    content=(root/'report.md').read_text('utf8')
    parts=[];table=False
    for line in content.splitlines()+['']:
        if not line.startswith('|')and table:
            parts.append('</tbody></table></div>');table=False
        if line.startswith('|'):
            if line.startswith('| ---'):continue
            items=[markdown(x.strip())for x in line.strip('|').split('|')]
            if not table:
                parts.append('<div class="sheet"><table><thead><tr>'+''.join('<th>'+v+'</th>' for v in items)+'</tr></thead><tbody>')
                table=True
            else:parts.append('<tr>'+''.join('<td>'+v+'</td>'for v in items)+'</tr>')
        elif line.startswith('## '):parts.append('<h2>'+markdown(line[3:])+'</h2>')
        elif line.startswith('# '):parts.append('<h1>'+markdown(line[2:])+'</h1>')
        elif line:parts.append('<p>'+markdown(line)+'</p>')
    shell="""<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>MORAI-Polish 2.0 · 实测报告</title>
<style>
*{box-sizing:border-box} body{background:#f4f6f9;color:#162733;margin:0;font:16px/1.8 'Segoe UI','Microsoft YaHei',sans-serif}
main{max-width:1060px;margin:44px auto;background:white;border-top:5px solid #14796c;padding:44px 62px;border-radius:12px;box-shadow:0 6px 28px #28454c0c}
h1,h2{line-height:1.35;color:#13333b}h1{font-size:32px;margin:12px 0}h1+p{color:#537077;font-size:14px} h2{margin:44px 0 16px;font-size:23px;border-top:1px solid #dee6e9;padding-top:28px}
p{margin:14px 0} .sheet{overflow:auto;border:1px solid #dfe8ea;border-radius:9px;margin:20px 0}
table{border-collapse:collapse;width:100%;font-size:14px;font-variant-numeric:tabular-nums}tr+tr{border-top:1px solid #e7eff1}
th,td{text-align:right;padding:12px 14px;white-space:nowrap}th{background:#e8eff2;color:#233c42;font-weight:600}td:first-child,th:first-child{text-align:left}
tbody tr:hover{background:#eff8f6}b,a{color:#08695c}header{font-weight:600;letter-spacing:.1em;color:#14796c;font-size:13px}
@media(max-width:760px){main{margin:0;padding:24px 16px}h1{font-size:26px}td,th{padding:10px}}
@media print{main{box-shadow:none;margin:0;padding:12px}.sheet{break-inside:avoid}body{font-size:12px}td,th{padding:5px;font-size:11px}}
</style><main><header>MORAI &nbsp; / &nbsp; 本地语音实验 &nbsp; &nbsp; 2.0</header>"""
    (root/'comparison.html').write_text(shell+'\n'.join(parts)+'</main></html>','utf8')
    (root/'verify20.ps1').write_text((HERE/'verify20.ps1').read_text('utf-8-sig'),'utf-8-sig')
    (root/'NOTICE.txt').write_text('MORAI-Polish 2.0\n本轮复用 1.9 参数，更新默认转写和文字预览的推理逻辑。保留以下原始署名和许可。\n\n'+(parent/'NOTICE.txt').read_text('utf8'),'utf8')

def checksum(f):
    sha=digest(f)
    f.with_suffix('.sha256').write_text(sha+'  '+f.name+'\n','ascii')
    with zipfile.ZipFile(f)as z:
        assert not z.testzip()
    print(f.name,f.stat().st_size,sha,flush=True)

def sources():
    src=root/'MORAI-Polish-2.0-source.zip'
    old=parent/'MORAI-Polish-1.9-source.zip'
    assert digest(old)=='c173aeb6431f0f92a16eb26c77e2bd51b97c1b4f97cd698bce81b0e6beab9fce'
    with zipfile.ZipFile(src,'w',zipfile.ZIP_DEFLATED,compresslevel=4)as z:
        z.write(old,'previous/'+old.name,compress_type=zipfile.ZIP_STORED)
        for p in sorted(HERE.glob('*')):
            if (p.suffix in ('.py','.json','.ps1','.md') or p.name=='.gitattributes') and p.is_file():
                z.write(p,'tools/speech/polish/v20/'+p.name)
        for n in ['NOTICE.txt','README.md','report.md','REPRODUCE.md']:z.write(root/n,n)
    checksum(src)

def binding():
    scores={k:load(w/('summary-'+k+'.json'))for k in ('latency','words','context','voice')}
    scores.update(gates=load(w/'gates.json'),protocol=load(w/'protocol-test.json'))
    cfg=load(root/'model/generator.json')
    assert all((root/'model'/k).stat().st_size==n and digest(root/'model'/k)==digest(parent/'model'/k)for k,n in cfg['sizes'].items())
    assert sum(cfg['sizes'].values())==244927404
    scores['deployed']=dict(version='2.0',modelVariant=cfg['variant'],checkpoint=cfg['checkpoint'],
        unchangedParameters=12,bytes=cfg['bytes'],engine=identity(root),app=digest(root/'MORAI-Polish.exe'),
        guardTest=digest(HERE/'quality20.py'),score=digest(HERE/'score20.py'),preview=digest(root/'preview.png'))
    assert scores['deployed']['engine']
    for suite in ('new','legacy'):
        a=scores['gates'][suite]
        assert a['before']==a['after'] and a['tag']==digest(root/'polish19.py')
        assert scores['words'][suite]['final']['unchanged']==scores['words'][suite]['final']['controls']
    rounds={}
    for keys in COHORTS.values():
        for key in keys.split():
            a,b=[load(w/'numbers'/(tag+'-'+key+'.json'))for tag in ('p20','r20')]
            assert a['primary']==b['primary'] and a['source']==b['source']
            assert fingerprint(b['items'])==b['results']
            assert [z['text']for z in a['items']]==[z['text']for z in b['items']],key
            rounds[key]=dict(n=len(b['items']),engine=b['meta']['code'],hash=b['results'],
                             texts=fingerprint([z['text']for z in b['items']]),traceIdentical=b['results']==a['results'])
    assert sum(z['n'] for z in rounds.values())==6731
    scores['secondPass']=rounds
    # Warm single-engine verification of the actual installation.
    check=load(w/'latency-ship.json')
    assert check['inputs']==scores['latency']['inputs'] and check['order']==scores['latency']['order']
    assert check['engine']['python']==identity(root) and check['summary']['confirmed']==176
    scores['installationTiming']=check['summary']
    save(ev/'results.json',scores)
    timings={}
    for tag in ('p19','p20','4B','ship'):
        data=load(w/('latency-'+tag+'.json'))
        timings[tag]=[{k:v for k,v in t.items()if k not in ('content',)} for t in data['rows']]
    save(ev/'timing.json',timings)
    print('verified',scores['voice']['n'],scores['installationTiming']['end'],flush=True)

def ship():
    names={}
    for p in sorted(root.rglob('*')):
        if not p.is_file() or p.suffix in ('.zip','.sha256') or p==ev/'deployment.json':continue
        name=p.relative_to(root).as_posix()
        assert p.suffix not in ('.log','.tmp','.pcm','.wav','.pyc','.parquet')and '__pycache__'not in name
        names[name]=digest(p)
    save(ev/'deployment.json',dict(version='2.0',files=len(names),bytes=244927404,entries=names))
    dst=root/'MORAI-Polish-2.0.zip'
    with zipfile.ZipFile(dst,'w',zipfile.ZIP_DEFLATED,compresslevel=4)as z:
        for k in [*names,'evaluation/deployment.json']:
            z.write(root/k,'morai-polish-20/'+k,compress_type=zipfile.ZIP_STORED if k.endswith('.onnx.z')else zipfile.ZIP_DEFLATED)
    checksum(dst)

for key in sys.argv[4:]:
    dict(render=render,sources=sources,binding=binding,ship=ship)[key]()
