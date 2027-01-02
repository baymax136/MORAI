"""Post-integration check, newly written legitimate homophones. All systems get only text."""
from pathlib import Path
from argparse import Namespace
from hashlib import sha256
import sys,json
from compare import sayit
from contrast import key
from bench13 import read,metrics
from twelfth import Editor as Previous
from thirteenth import Editor
from controlled13 import seen
from lexicon12 import ENTRIES

# The same character sequence is an ASR substitution on one side, legitimate on the other.
PAIRS=[
 ('马头','码头','乘客在河边的马头等待渡船。','骑手轻轻拍了拍马头。'),
 ('公园','公元','这一年对应的是公园九百六十年。','河边的公园增设了长椅。'),
 ('义务','异物','如果有义务进入眼睛要及时处理。','保护环境是每个人的义务。'),
 ('形式','刑事','这位律师主要办理形式案件。','家长会今年采用线上的形式。'),
 ('形式','行驶','货车正在高速公路上匀速形式。','课程的形式由学生自己决定。'),
 ('公式','公示','录取名单将在大厅公式三天。','请把黑板上的数学公式抄下来。'),
 ('学位','穴位','推拿师指出了手臂上的几个学位。','她在国外获得了硕士学位。'),
 ('部属','部署','工程师在本地部属了测试环境。','他给每一位部属都安排了任务。'),
 ('产地','场地','下周训练的产地还没确定。','包装盒上注明了水果的产地。'),
 ('权利','权力','任何人都不能滥用手中的权利。','每个人都有表达意见的权利。'),
 ('名义','名医','村里来了一位擅长针灸的名义。','这是以班级的名义捐出的。'),
 ('学历','学力','他凭借同等学历申请了这次考试。','请把最高学历填在表格中。'),
 ('终止','中指','他右手的终止受了轻伤。','双方商定提前终止合作。'),
 ('记忆','技艺','这位师傅的雕刻记忆令人赞叹。','这张照片勾起了我童年的记忆。'),
 ('闲置','限制','景区准备闲置每天入园的人数。','隔壁有两间闲置的教室。'),
 ('事迹','试剂','做实验前要看清化学事迹的标签。','她的先进事迹已经登上了报纸。')]
def run(work,parent,root,binpath,say):
    controls=read(root/'training.json')
    a,b=Previous(parent/'model'),Editor(root/'model')
    existing=[(e.source,e.target) for e in ENTRIES]+a.terms
    known=set(tuple(p) for f in ['directions','context-directions'] for p in read(work/(f+'.json')))
    exposed={h for stage in ['phonetic','context'] for values in read(work/(stage+'-hashes.json')).values() for h in values}
    items=[]
    from judge import letters
    for i,(x,y,src,normal) in enumerate(PAIRS):
        assert x in src and x in normal and y!=x
        for c in [True,False]:
            s=src if c else normal
            t=s.replace(x,y) if c else s
            assert not any(sha256(letters(v).encode()).hexdigest() in exposed for v in [s,t])
            items.append(dict(input=s,expected=t,pair=i+1,group='应替换' if c else '应保留',id=len(items)+1,
                              legacy=seen(src,src.replace(x,y),existing),direction=seen(src,src.replace(x,y),known),
                              suite='contrast'))
    drafts={str(i):s['input'] for i,s in enumerate(items)}
    answers,worker=sayit(Namespace(bin=binpath,sayit=say,repeat=1,score_empty=True),'4B',drafts,target_lang='中文')
    assert worker['gpu'] and set(answers)==set(drafts)
    for i,row in enumerate(items):
        x=row['input']
        value,row['stats']=b.analyze(x)
        row['output']={'asr':x,'1.2':a.polish(x),'1.3':value,'base':value,'4B':answers[str(i)]['text']}
        row['exact']={k:key(v)==key(row['expected']) for k,v in row['output'].items()}
    summary={k:dict(correct=sum(t['exact'][k] for t in items[::2]),kept=sum(t['exact'][k] for t in items[1::2]),
                     both=sum(u['exact'][k] and v['exact'][k] for u,v in zip(items[::2],items[1::2]))) for k in ('1.2','1.3','4B')}
    r=dict(model=controls['sha256'],worker=worker,summary=summary,rows=items)
    (root/'ambiguity.json').write_text(json.dumps(r,indent=2,ensure_ascii=False),'utf8')
    print(summary)
if __name__=='__main__':run(*map(Path,sys.argv[1:]))
