"""Freeze before opening the new evaluation results. Older panels are development only."""
import hashlib,json,sys,shutil
from pathlib import Path
from fourteenth import Editor,digest
from contrast import key
from judge import letters

def read(file):
    return json.loads(file.read_text('utf8'))

def probe(model):
    # Manually authored pilot prompts used while developing 1.3, not a test score.
    controls=['这是一个新发明。','天气很好。','明明说好要来了。','我们学习正确的汉字。','她已经学会了打篮球。',
              '他们在楼下等车。','我把会议纪要交给了负责人。','学校放假了。','把这本书还给她。','我正在写申请书。']
    change=[('游泳管','游泳馆','暑假快到了我们一起去游泳管吧。'),
            ('资原','资源','请珍惜水资原。'),('蓝球','篮球','我们周末一起去篮球场打蓝球。'),
            ('高速公露','高速公路','这条高速公露要重新维修。'),('邀请涵','邀请函','收到了新的邀请涵。'),
            ('洗衣几','洗衣机','请在停车场附近的洗衣几旁边等我。')]
    seams=[('他计划','他准备去校门口接孩子。'),('我打算','我原本想吃点水果。'),
           ('老师刚','老师刚进教室。'),('小高以为','小高本来以为外面在下雨。'),
           ('我非常喜欢','我还是非常喜欢画画。'),('哥哥去','哥哥打算去买巧克力。')]
    e=Editor(model)
    keep=sum(key(x)==key(e.polish(x)) for x in controls)
    correct=sum(key(x.replace(a,b))==key(e.polish(x)) for a,b,x in change)
    restart=sum(key(b)==key(e.polish(a+' '+b,segments=[dict(text=a,start=0,end=1100),
                  dict(text=b,start=1750,end=4500)])) for a,b in seams)
    return dict(keep=keep,nKeep=len(controls),correct=correct,nCorrect=len(change),restart=restart,nRestart=len(seams))

def release(work,parent,root):
    records={}
    checkpoints={s:read(work/(s+'.json')) for s in ('meaning','paired')}
    assert checkpoints['paired']['parent']==checkpoints['meaning']['sha256']
    assert digest(parent/'MORAI-Polish-1.3.safetensors')==checkpoints['meaning']['parent']
    src=Path(__file__).parent
    for stage,folder,dev,safety in [('meaning','candidate','dev-choices','safety'),('paired','adapted','ctx-choices','ctx-safety')]:
        base=work/folder
        cfg=read(base/'generator.json')
        previous=read(work/(dev+'.json'))
        safe=read(work/(safety+'.json'))
        assert cfg['adaptation']==stage and cfg['checkpoint']==previous['checkpoint']==checkpoints[stage]['sha256']
        assert all(digest(src/k)==digest(base/k)==v for k,v in previous['source'].items())
        assert all(digest(base/k)==v for k,v in cfg['files'].items())
        checks=probe(base)
        intact=all(x['n']==x['preserved'] for x in safe['suites'].values())
        hist=previous['suites']
        merit=sum(s['exact']-2*s['damage'] for s in hist.values())+previous['dev']['exact']
        merit+=previous['contrast']['correct']+2*previous['contrast']['keep']
        merit+=2*(checks['correct']+checks['restart'])+3*checks['keep']
        records[stage]=dict(folder=folder,development=previous,safety=safe,diagnostic=checks,merit=merit,eligible=intact)
        print(stage,merit,intact,checks,flush=True)
    winner=max((k for k in records if records[k]['eligible']),key=lambda k:(records[k]['merit'],k=='paired'))
    selected=work/records[winner]['folder']
    dst=root/'model'
    dst.mkdir(exist_ok=True)
    from package import RUNTIME
    for name in RUNTIME:
        path=(parent/'model' if name.startswith('LICENSE-') else selected)/name
        if (src/name).is_file():assert digest(path)==digest(src/name)
        shutil.copyfile(path,dst/name)
    for name in ['README.md','NOTICE.txt','verify.py']:
        shutil.copyfile(src/name,dst/name)
    f=work/(winner+'.safetensors')
    data=dict(checkpoints[winner],selectedStage=winner,stages=checkpoints,choices=records,
              release={k:digest(dst/k) for k in RUNTIME})
    assert digest(f)==data['sha256']
    assert sum(p.stat().st_size for p in dst.glob('*.onnx'))==252498380
    shutil.copyfile(f,root/'MORAI-Polish-1.4.safetensors')
    (root/'training.json').write_text(json.dumps(data,indent=2,ensure_ascii=False),'utf8')
    print(winner,data['sha256'],flush=True)

if __name__=='__main__':
    release(*map(Path,sys.argv[1:]))
