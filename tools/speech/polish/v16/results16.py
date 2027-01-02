"""Build local, script-free inputs for a self-contained review report."""
import json,sys
from pathlib import Path

GROUPS=dict(all=['session15','read15','session16','read16','reserve16'],
            old=['session15','read15'],new=['session16','read16','reserve16'],
            talk=['session15','session16','reserve16'],read=['read15','read16'])
def combine(rows):
    out={key:sum(row[key] for row in rows) for key in ('n','characters','edits','damage','exact','better','worse','changed')}
    out['cer']=round(100*out['edits']/out['characters'],4)
    return out

def build(root):
    def load(k):return json.loads((root/(k+'.json')).read_text('utf8'))
    style=load('faithful')
    eq=load('typography')
    data=dict(groups={},normalized={},cases=load('text')['rows'],loss=[],blind=load('blind'))
    for src in ['small','large']:
        sets=data['groups'][src]={}
        extra=data['normalized'][src]={}
        for g,banks in GROUPS.items():
            ids=[name+'-'+src for name in banks]
            sets[g]={}
            extra[g]={}
            for name in ['asr','1.5','1.6','4B','faithful']:
                sets[g][name]=combine([style[k]['metrics'] if name=='faithful' else load(k)['summary']['all'][name] for k in ids])
                extra[g][name]=combine([style[k]['normalized'] if name=='faithful' else eq[k]['normalized'][name] for k in ids])
        assert sets['all']['1.6']['n']==368 and sets['all']['asr']['characters']==9298
        print(src,'main',[(k,r['edits'],r['exact'],r['damage']) for k,r in sets['all'].items()])
        print(src,'neutral',[(k,r['edits'],r['characters']) for k,r in extra['all'].items()])
    loss={}
    for title,label in [('受损初稿','asr'),('1.5','1.5'),('说吧 4B','4B'),('1.6 文字','1.6'),('限时复听','selective'),('全量复听','1.6+audio')]:
        m=combine([load('loss-'+suite)['summary']['all'][label] for suite in ('stress','confirm')])
        data['loss'].append([title,m['edits']])
        loss[label]=m
    data['interrupted']=loss
    print('interrupted',[(k,v['edits'],v['exact'],v['characters']) for k,v in loss.items()])
    template=Path(__file__).with_name('review.html').read_text('utf8')
    content=json.dumps(data,ensure_ascii=False,separators=(',',':')).replace('<','\\u003c')
    (root/'review.html').write_text(template.replace('__DATA__',content),'utf8')
    del data['cases']
    (root/'scores.json').write_text(json.dumps(data,ensure_ascii=False,indent=2),'utf8')
if __name__=='__main__':build(Path(sys.argv[1]))
