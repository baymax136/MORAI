"""Post-hoc descriptive diagnostic only. Neither training nor inference uses these labels."""
import json
from pathlib import Path
import re
import sys
import unicodedata

# Literal alternatives in chronological order. Check the reference and the original
# authored prompt before computing anything. Do not infer intent or accept paraphrases.
SINGLE=[
    '绿色 红色 蓝色','苏州 杭州 扬州','周二 周三 周五','厨房 客厅 阳台',
    '三点 四点 五点','馄饨 米粉 烧麦','飞机 火车 高铁','两间 三间 四间',
    '黑色 白色 灰色','明天 后天 今天','红茶 牛奶 豆浆','八点 十点 三点',
    '六点 七点 八点','书店 超市 菜场','紫色 粉色 黄色','二十分钟 十五分钟 十分钟']
PAIR=[
    '包子 面条 米粥','红色 灰色 绿色','周二 周五 周六','果汁 绿茶 白水',
    '九点 十点 十一点','车站 公园 广场','卧室 客厅 书房','三份 两份 四份',
    '六点 八点 九点','公交 地铁 火车','粉色 蓝色 紫色','星期五 星期四 星期一']
NUMBERS={'两':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','十':'10','十一':'11',
         '九':'9','二十':'20','十五':'15','三十':'30','四十':'40','五十':'50'}


def norm(t):
    return re.sub(r'[一两二三四五六七八九十]+(?=分钟|秒|张|点|间|份)',lambda m:NUMBERS.get(m[0],m[0]),
                  unicodedata.normalize('NFKC',t))


def measure(root):
    raw=json.loads(Path(__file__).with_name('pairs11.json').read_text('utf8'))
    paired=[r['left']+r['right'] for r in raw if r['group']=='连续改口']
    report={}
    for k in ('text','voice','pairs'):
        rows=json.loads((root/(k+'.json')).read_text('utf8'))['rows']
        items=[r for r in rows if r['group']=='连续改口']
        if k=='text':
            original=[r['input'] for r in items]
        prompts=paired if k=='pairs' else original
        labels=PAIR if k=='pairs' else SINGLE
        out=report[k]={m:{c:[] for c in ('sole','mixed','missing')} for m in ('asr','1.0','1.1','4B')}
        for r,vals,source in zip(items,labels,prompts,strict=True):
            alternatives=norm(vals).split()
            final=alternatives[-1]
            options=re.compile('|'.join(sorted(alternatives,key=len,reverse=True)))
            assert options.findall(norm(source))==alternatives
            assert options.findall(norm(r['expected']))==[final]
            for m,counts in out.items():
                got=options.findall(norm(r['output'][m]))
                state='sole' if got==[final] else 'mixed' if final in got else 'missing'
                counts[state].append(r['id'])
    (root/'choices.json').write_text(json.dumps(report,indent=2),'utf8')
    for k,models in report.items():
        print(k,{m:tuple(map(len,c.values())) for m,c in models.items()})


if __name__=='__main__':
    measure(Path(sys.argv[1]))
