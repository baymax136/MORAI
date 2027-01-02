"""Independent Chinese text probes. Pattern checks, not a human meaning judgment.

Each tuple contains a draft, an acceptable example, mandatory patterns, and
optionally an obsolete value. Only drafts are supplied to the editors.
"""
import argparse
from collections import Counter
from pathlib import Path
import random
import re
import sys
import unicodedata

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from bench17 import collect_control, fingerprint, load_model, predict, read
from score17 import save


DATA = {
    'revision': [
        ('麻烦给小林订周二的车票，不对，是周五的车票。', '麻烦给小林订周五的车票。', ('小林', '周五|星期五', '车票'), '周二|星期二'),
        ('把发票发到财务群，等一下，改成发给许经理。', '把发票发给许经理。', ('发票', '许经理'), '财务群'),
        ('我明天下午两点到店，哦说错了，是四点到店。', '我明天下午四点到店。', ('明天', '下午', '四点|4点|16:00', '到店'), '两点|二点|2点|14:00'),
        ('接送地点写南门，啊不，写北门，别忘了。', '接送地点写北门，别忘了。', ('接送', '北门'), '南门'),
        ('标题用春日计划，说反了，应该是计划春日。', '标题用计划春日。', ('标题', '计划春日'), '春日计划'),
        ('合同打印三份，不好意思，我数错了，打印五份。', '合同打印五份。', ('合同', '打印', '五份|5份'), '三份|3份'),
        ('我们先看销售表，哎不对，先看库存表。', '我们先看库存表。', ('先', '库存表'), '销售表'),
        ('给我订一杯拿铁，算了，换成美式，还是去冰。', '给我订一杯去冰美式。', ('美式', '去冰|不加冰'), '拿铁'),
        ('送货地址写海棠路，等等，我说错了，是海星路。', '送货地址写海星路。', ('送货|地址', '海星路'), '海棠路'),
        ('面试安排在会议室甲，改一下，会议室乙。', '面试安排在会议室乙。', ('面试', '会议室乙|乙会议室'), '会议室甲|甲会议室'),
        ('附件就发草稿版，不，我说错了，发签字版。', '附件发签字版。', ('附件', '签字版'), '草稿版'),
        ('请联系王老师，啊不是，是汪老师，三点水的汪。', '请联系汪老师，三点水的汪。', ('联系', '汪老师'), '王老师'),
    ],
    'negative': [
        ('请不要删掉旧备份，今天只清空缓存。', ('不.{0,3}删.{0,4}旧备份|保留旧备份', '只.{0,3}清空缓存')),
        ('只发给陈工，先别发给客户。', ('只发给陈工', '(别|不要|暂不)发给客户')),
        ('我没让你取消订单，我只是问能不能改地址。', ('没.{0,4}取消订单', '能不能改地址|能否改地址')),
        ('今天不安排加班，周末也不安排。', ('今天不安排加班', '周末也?不安排')),
        ('钥匙放前台，密码不要留在前台。', ('钥匙放.{0,2}前台', '密码.{0,2}(别|不要|不能)留.{0,2}前台')),
        ('没有主管签字之前，不允许发货。', ('没.{0,3}主管签字|主管.{0,2}未签字', '不允许发货|不能发货|不得发货')),
        ('下周去杭州，不去苏州。', ('下周去杭州', '不去苏州')),
        ('别改报价，只改封面日期。', ('(别|不要)改报价', '只改封面日期')),
        ('这笔钱暂时不用退，先退上一笔。', ('这笔钱.{0,3}不用退', '先退上一笔')),
        ('快递不要放在门口，放到柜子里。', ('(不要|别)放.{0,2}门口', '放.{0,2}柜子里')),
        ('不需要彩印，但是必须双面打印。', ('不需要彩印|不用彩印', '必须双面打印')),
        ('我没说停工，我说的是暂停验收。', ('没说停工', '暂停验收')),
    ],
    'roles': [
        ('小胡负责签到，小杜负责拍照。', ('小胡.{0,3}签到', '小杜.{0,3}拍照')),
        ('白色那箱给楼上，蓝色那箱给楼下。', ('白色.{0,5}楼上', '蓝色.{0,5}楼下')),
        ('小何借给小周两百元，小周还了五十元。', ('小何借给小周(两百|二百|200)元', '小周还了?(五十|50)元')),
        ('杭州的货周四发，南京的货周六发。', ('杭州.{0,4}(周四|星期四)', '南京.{0,4}(周六|星期六)')),
        ('王敏负责核实价格，黄敏负责确认库存。', ('王敏.{0,5}价格', '黄敏.{0,5}库存')),
        ('抄送研发组，收件人是测试组。', ('抄送.{0,2}研发组', '收件人.{0,2}测试组')),
        ('左边的打印机缺纸，右边那台缺墨。', ('左边.{0,6}缺纸', '右边.{0,5}缺墨')),
        ('甲方支付运费，乙方承担保险费。', ('甲方.{0,3}运费', '乙方.{0,3}保险费')),
        ('周一交初稿，周三交终稿。', ('(周一|星期一).{0,2}初稿', '(周三|星期三).{0,2}终稿')),
        ('买苹果三斤，梨两斤。', ('苹果(三|3)斤', '梨(两|二|2)斤')),
        ('厨房窗户关上，阳台窗户留条缝。', ('厨房.{0,4}关上', '阳台.{0,4}留条缝')),
        ('给前台一把钥匙，给仓库两把。', ('前台(一|1)把', '仓库(两|二|2)把')),
    ],
    'literal': [
        ('项目名就叫“没有名字”，五个字改成四个字了。', ('没有名字', '四个字|4个字')),
        ('文件名是 data_006.tsv，后缀不要改。', ('data_006[.]tsv', '(不要|别)改')),
        ('他说的原话是“别来”，只引用这两个字。', ('别来', '两个字|2个字')),
        ('订单是 008905，最前面有两个零。', ('008905', '两个零|2个零')),
        ('两个标签分别写成 A-7 和 A_7。', ('a-7', 'a_7')),
        ('标题保留“雨雨雨”，是连续三个雨字。', ('雨雨雨', '三个雨|3个雨')),
        ('密码提示写“不是密码”，请照原文输入。', ('不是密码', '原文')),
        ('报价是 2.05 元，税率是 1.5%。', ('2[.]05元', '1[.]5%')),
        ('收件人是严妍，严肃的严，妍丽的妍。', ('严妍', '严肃的严', '妍丽的妍')),
        ('版本锁定在 v1.09.0，最后的零也保留。', ('v1[.]09[.]0', '保留')),
        ('请把“登机”两个字换成“登记”。', ('登机', '换成登记')),
        ('记一下，货架号是 B03-09，箱号是 C03-90。', ('货架号是?b03-09', '箱号是?c03-90')),
    ],
    'repair': [
        ('客户想查询快递的无流信息。', '客户想查询快递的物流信息。', ('客户', '物流信息|快递信息')),
        ('这台电脑需要从新启动才能更新。', '这台电脑需要重新启动才能更新。', ('电脑', '重新启动|重启', '更新')),
        ('出差结束后请把发票交给财务报消。', '出差结束后请把发票交给财务报销。', ('发票', '财务', '报销')),
        ('请在指定的窗口领取行里。', '请在指定的窗口领取行李。', ('窗口', '行李')),
        ('票已经买好了，麻烦把型程单发来。', '票已经买好了，麻烦把行程单发来。', ('票', '行程单')),
        ('文件已经上传到共享文见夹。', '文件已经上传到共享文件夹。', ('上传', '共享文件夹|共享目录')),
        ('施工期间，车辆请绕到通行。', '施工期间，车辆请绕道通行。', ('施工', '车辆', '绕道|绕行')),
        ('请把资料打包成压缩文见再发送。', '请把资料打包成压缩文件再发送。', ('资料', '压缩文件|压缩包', '发送|发出')),
        ('明天开会之前先检查投影一。', '明天开会之前先检查投影仪。', ('明天', '检查', '投影仪|投影设备')),
        ('我去车站自助售票机上取漂。', '我去车站自助售票机上取票。', ('车站', '取票')),
        ('记得备份相册，以免照片对失。', '记得备份相册，以免照片丢失。', ('备份', '照片', '丢失|遗失|丢了')),
        ('这款耳机还在保修期内，可以免费维休。', '这款耳机还在保修期内，可以免费维修。', ('耳机', '保修', '免费维修|免费修理')),
    ],
}


def checks(text, required, obsolete=None):
    norm = re.sub(r'[\s，、“”‘’。！？!?；,;]+', '', unicodedata.normalize('NFKC', text).casefold())
    facts = all(re.search(pattern, norm) for pattern in required)
    return facts, facts and (obsolete is None or not re.search(obsolete, norm))


def cases():
    rows = []
    for group, items in DATA.items():
        assert len(items) == 12
        for item in items:
            x, y, patterns, obsolete = ((item[0], item[0], item[1], None) if len(item) == 2
                                         else (*item, None) if len(item) == 3 else item)
            assert checks(y, patterns, obsolete) == (True, True), y
            assert checks(x, patterns, obsolete) == (group != 'repair', group not in ('revision', 'repair')), x
            rows.append(dict(input=x, expected=y, group=group, patterns=patterns, obsolete=obsolete))
    random.Random(171219).shuffle(rows)
    return rows


def run(args):
    rows = cases()
    inputs = {str(i): row['input'] for i, row in enumerate(rows)}
    path = lambda v: args.work / f'intent-{v}.json'
    if args.version == 'report':
        outputs, models = {'asr': inputs}, {}
        for v in ('1.6', '1.7', '4B'):
            doc = read(path(v))
            assert doc['inputs'] == fingerprint(inputs)
            models[v] = doc['worker']
            outputs.update(doc['outputs'])
        summary = {}
        for i, r in enumerate(rows):
            r.update(output={}, facts={}, resolved={})
            for label, output in outputs.items():
                text = r['output'][label] = output[str(i)]
                facts, resolved = checks(text, r['patterns'], r['obsolete'])
                r['facts'][label] = facts
                r['resolved'][label] = resolved
                for group in ('all', r['group']):
                    summary.setdefault(group, {}).setdefault(label, Counter()).update(n=1, facts=int(facts), resolved=int(resolved))
        save(args.root / 'intent17.json', dict(summary=summary, worker=models, rows=rows))
        print(summary)
        return
    if args.version == '4B':
        raw, info = collect_control(args, inputs)
        outputs = {'4B': {k: v['text'] for k, v in raw.items()}}
    else:
        editor, info = load_model(args)
        def test():
            return {k: predict(editor, text, 'text', None, None)[0]['text'] for k, text in inputs.items()}
        outputs = {args.version: test()}
        if args.version == '1.7':
            editor.faithful = False
            outputs['1.7-tidy'] = test()
    save(path(args.version), dict(inputs=fingerprint(inputs), worker=info, outputs=outputs))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('work', type=Path)
    parser.add_argument('version', choices=['1.6', '1.7', '4B', 'report'])
    parser.add_argument('root', type=Path)
    parser.add_argument('--sayit', type=Path)
    run(parser.parse_args())
