"""Post-hoc descriptive diagnostic only. Neither training nor inference uses these labels."""
import json
from pathlib import Path
import re
import sys
import unicodedata

# Literal alternatives in chronological order. Check the reference and the original
# authored prompt before computing anything. Do not infer intent or accept paraphrases.
SINGLE=[
    '蓝色 绿色 棕色','周三 周四 周六','牛奶 豆浆 咖啡','上午十点 上午十一点 下午两点',
    '青岛 大连 厦门','五秒 十秒 十五秒','白色 粉色 黑色','鞋柜上 窗台上 书架上',
    '黄色 蓝色 绿色','动车 飞机 轮船','星期一 星期二 星期天','四张 三张 两张',
    '六点 七点 八点','面条 米饭 饺子','明天 后天 今天','客厅 阳台 卧室']
PAIR=[
    '烤鱼 面条 火锅','三十分钟 四十分钟 五十分钟','白色 绿色 蓝色','成都 重庆 长沙',
    '周四 周六 周日','桌子上 床边 窗边','绿茶 红茶 花茶','三张 五张 六张',
    '高铁 公交 地铁','白色 灰色 蓝色','六点 七点 八点','星期二 星期五 星期六']
NUMBERS={'两':'2','三':'3','四':'4','五':'5','六':'6','七':'7','八':'8','十':'10','十一':'11',
         '十五':'15','三十':'30','四十':'40','五十':'50'}


def norm(t):
    return re.sub(r'[两三四五六七八十]+(?=分钟|秒|张|点)',lambda m:NUMBERS.get(m[0],m[0]),
                  unicodedata.normalize('NFKC',t))


def measure(root):
    raw=json.loads(Path(__file__).with_name('pairs.json').read_text('utf8'))
    paired=[r['left']+r['right'] for r in raw if r['group']=='连续改口']
    report={}
    for k in ('text','voice','pairs'):
        rows=json.loads((root/(k+'.json')).read_text('utf8'))['rows']
        items=[r for r in rows if r['group']=='连续改口']
        if k=='text':
            original=[r['input'] for r in items]
        prompts=paired if k=='pairs' else original
        labels=PAIR if k=='pairs' else SINGLE
        out=report[k]={m:{c:[] for c in ('sole','mixed','missing')} for m in ('asr','0.9','1.0','4B')}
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
