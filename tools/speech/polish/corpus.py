"""Reproducible, reference-free parallel training examples. No calls to ASR or other LMs."""
from pathlib import Path
import random
import re

from codec import BLANK, DELETE, MARKS, features, split

# Orthographic neighbours. A wrong form is introduced only inside a known,
# grammatical phrase. The clean and literal forms also occur as negative cases.
CONFUSIONS = {
    "服务器": ["服务期", "服务区", "服务其"], "连接": ["链接", "连结"], "超时": ["超市", "抄时"],
    "端口": ["断口", "端扣"], "重试": ["重式", "重视", "从事", "重置", "虫试"],
    "间隔": ["间格", "间各"], "最大": ["最打", "嘴大"], "次数": ["次树", "次书"],
    "发送": ["发宋", "发颂", "发松"], "按钮": ["按纽", "按扭"], "语音": ["语言", "语因"],
    "识别": ["时别", "识遍"], "登录": ["登陆", "登路"], "程序": ["成序", "诚序"],
    "调用": ["调佣", "掉用"], "运行": ["运型", "运形"], "部署": ["部暑", "部属"],
    "校验": ["效验", "校艳"], "权限": ["全线", "权线"], "同步": ["同部", "同布"],
    "保存": ["保村", "宝存"], "打开": ["打凯", "答开"], "模块": ["模快", "魔块"],
    "检查": ["检察", "剪查"], "功能": ["工能", "公能"], "更新": ["更心", "跟新"],
    "版本": ["板本", "版笨"], "界面": ["届面", "介面"], "开发": ["开法", "开罚"],
    "删除": ["删出", "山除"], "测试": ["测式", "测视"], "缓存": ["缓村", "换存"],
    "网络": ["网洛", "网路"], "自动": ["自冻", "字动"], "记录": ["纪录", "记路"],
    "发布": ["发部", "发步"], "项目": ["项木", "向目"], "分支": ["分之", "分只"],
    "反馈": ["反亏", "返馈"], "软件": ["软见", "软键"], "设置": ["设制", "涉置"],
    "输入": ["输如", "输人"], "输出": ["书出", "输初"], "文档": ["文挡", "文党"],
    "日志": ["日质", "日制"], "合并": ["和并", "河并"], "消息": ["消习", "消西"],
}
# Items in these lists are exchangeable alternatives for an explicit spoken revision.
CHOICES = ["浅灰色 深蓝色 白色 黑色 绿色 金色 黄色 红色", "周一 周二 周三 周末 下周 下个月",
           "小号 大号 中号 加大号", "透明 实心 空心 半透明", "左侧 右侧 中间 上方 下方",
           "北京 上海 武汉 广州 深圳 珠海", "表格 清单 摘要 报表 图表", "正常 只读 隐藏 可见"]
LITERALS = ["这里的链接可以直接复制", "服务区的停车位还够吗", "请重置密码", "我对这件事非常重视",
            "他从事教育工作", "超市今天开门吗", "请记录比赛成绩", "这门语言很好学", "这个回答不对",
            "对，这个值要保留", "不要把前一个版本删掉", "他问我到底对不对", "不要重复提交订单",
            "请从第一行复制到最后一行", "网络中断会丢失记录吗", "我们已经在交接了", "我想了想还是先不调整",
            "请把门打开，把窗也打开", "这个位置很重要很重要", "这两次不是同一个任务", "他在做语言研究",
            "这里是测试环境，那边是生产环境", "谢谢，谢谢大家", "这张图片不是我发的", "那个文件夹在哪儿"]
OBJECTS = "弹窗 侧栏 进度条 预览框 通知区域 导航栏 播放控件 提示框 对话框 下载列表 编辑器 标题 目录".split()
TERMS = "SQLite Git Rust Linux Go Windows Swift API GPU HTTP CSS Vue Redis UDP Node React XML".split()


def examples(data, seed, size, dev=False):
    rng = random.Random(seed)
    pick, chance = rng.choice, rng.random
    plain = sorted({s.split("\t")[2] for s in Path(data).read_text("utf8").splitlines() if s.count("\t") >= 3})
    plain = [s for s in plain if 9 < len(s) < 85]
    verbs = ["麻烦你", "能不能", "我还想", "请先", "接着", "如果可以就", "请帮我", "记得", ""] if not dev else ["过会儿", "稍后请", "顺便", "晚点能否"]
    intros = ["今天", "上班时", "上周六", "昨天晚上", "上次开会时", "午休前", "过一会儿", "前几天"]
    things = ["小组的计划", "一份合同", "预算", "工作报告", "新的需求", "培训安排", "周报", "售后情况",
              "测试结果", "那条消息", "新买的相机", "同事的建议", "发来的邮件", "明年的行程"]
    reserved = set()

    def number():
        digits = "零一二三四五六七八九幺"
        series = lambda n: "".join(rng.choices(digits, k=n))
        return pick([f"{series(1)}点{series(1)}点{series(2)}", f"百分之{pick(digits[1:10])}十{pick(digits[1:10])}",
                     f"{pick(digits[1:10])}百{pick(digits[1:10])}十毫秒", f"{series(5)}",
                     f"{series(1)}.{series(1)}.{series(2)}", f"{series(3)}点{series(2)}"])

    def sentence():
        role = rng.randrange(14)
        obj = pick(OBJECTS if not dev else ["音量条", "背景图", "搜索栏", "书签"])
        tech = pick(TERMS if not dev else ["Kotlin", "CMake", "Firefox"])
        n = str(rng.randint(1, 986))
        if role < 3:
            return pick(plain)
        if role == 3:
            return pick(LITERALS) + pick(["。", "？"])
        if role in (10, 11):
            return (pick(["上次的读数是", "昨天记录的是", "这一项是", "刚刚测到的结果是", "旧的参数是",
                          "标识为", "推荐值是", "请保留数值"]) + number() +
                    pick(["。", "，另一个是", "，第二项是", "，原值为"]) + number() + pick(["。", "，都别调整。"]))
        if role == 12:
            return pick(["刚才是谁在找我？", "你看过展览了吗？", "我听见外面好像有动静。", "现在该坐哪班列车？",
                         "方便一起吃晚饭吗？", "想过了，我觉得还行。", "你是不是也很担心？", "不，我还没考虑好。"]) + pick(plain)
        if role == 13:
            return pick(["要不要提交反馈？", "请把软件设置导出到文档。", "先把文档合并，然后保存日志。",
                         "你叫我怎么输入消息？", "消息已经发了吗？", "今天我们做了三次尝试。",
                         "日志里有输出记录。", "你写的是日记，日记里还提到了旅行。", "不必修改原有的设置。"])
        if role < 6:
            return (pick(intros) + pick(["我们讨论了", "我又想起了", "我在整理", "大家提到了", "他们正在准备"])
                    + pick(things) + "，" + pick(["有什么要补充的吗？", "你那边方便吗？", "您还记得吗？",
                                             "这件事我会继续跟进。", "等下再和你说。", "先别着急。"]))
        topic = pick([
            f"把{obj}的宽度设为{n}像素", f"检查{tech}模块的登录权限", f"部署本次的开发版本",
            f"给{tech}程序增加缓存", f"检查服务器配置和端口", f"将连接超时设为{n}分钟",
            f"把重试间隔缩短到{n}秒", f"将最大重试次数改为{n}次", f"修复语音识别功能",
            f"打开{obj}的自动同步", f"测试发送按钮的位置", f"保存所有的语音记录",
            f"更新{tech}项目的分支", f"检查网络连接", f"校验程序的运行状态", f"打开{obj}界面",
            f"禁止自动删除旧版本", f"检查调用次数", f"发布{tech}模块的测试版本",
            f"把{tech}升级到{n}.{rng.randint(0, 9)}.{rng.randint(0, 99)}", f"将{obj}调整为{n}%"])
        return pick(verbs) + topic + pick(["。", "。", "，可以吗？", "，确认以后再继续。", "，别动其他的设置。"])

    for _ in range(size):
        aligned = []
        for j in range(pick([1, 1, 2, 2, 3])):
            revised = chance() < .21
            if revised:
                group = rng.randrange(len(CHOICES))
                one, two = rng.sample(CHOICES[group].split(), 2)
                noun = pick([pick(OBJECTS), "衣服", "背景", "标志"]) if group == 0 else [
                    "", "日期", "尺寸", "样式", "位置", "目的地", "输出格式", "显示方式"][group]
                action = pick(["换成", "改为", "调成", "改成", "设为", "用", "选择"])
                left = pick(verbs) + pick(["把", "将"]) + noun + action
                right = pick(["。", "，其他部分不变。", "，先不要提交。", "，这样可以吗？"])
                text = left + two + right
                extra = one + pick(["，不对，", "。不对，", "说错了，", "，我是说", "，不，", "不对",
                                    "，不对。", "，应该是", "，还是", "，改一下，"]) + pick([action, "", "换成", "用", "改成"])
            else:
                text = sentence()
            if j and chance() < .35:
                text = pick(["另外，", "还有，", "接下来，", "最后，", "对了，"]) + text
            w, m = split(text)
            if not w:
                continue
            if j and aligned and aligned[-1][3] in ("。", "？", "！") and re.match(r"(另外|还有|最后|接下来|对了)", text):
                aligned[-1][3] += "\n"
            # [input unit, observed punctuation, lexical output, desired punctuation]
            row = [[word, mark, BLANK, mark] for word, mark in zip(w, m)]
            if revised:
                idx = len(split(text[:text.index(two)])[0])
                a, b = split(extra)
                row[idx:idx] = [[x, y, DELETE, ""] for x, y in zip(a, b)]
            elif chance() < .56:
                candidates = [key for key in CONFUSIONS if key in text]
                if candidates:
                    phrase = pick(candidates)
                    offset = len(split(text[:text.index(phrase)])[0])
                    for k, c in enumerate(pick(CONFUSIONS[phrase]), offset):
                        token = row[k]
                        if c != token[0]:
                            token[2], token[0] = token[0], c
            if not revised and chance() < .05:
                # Learn insertions via bigrams, including missing word endings.
                ok = [k for k in range(1, len(row)) if row[k][0] in "的了是一在不和个到为上下有将用把么地得"
                      and not row[k-1][1] and re.fullmatch("[一-鿿]", row[k-1][0])
                      and row[k][2] == row[k-1][2] == BLANK]
                if ok:
                    k = pick(ok)
                    gone = row.pop(k)
                    row[k-1][2] = "+" + gone[0]
                    row[k-1][3] = gone[3]
            if not revised and chance() < .43 and len(row) > 6:
                i = 0 if chance() < .42 else rng.randrange(len(row)-3)
                n = rng.randint(2, min(len(row)-i, pick([4, 8, 14, 25])))
                clone = [[x, y, DELETE, ""] for x, y, _, _ in row[i:i+n]]
                clone[-1][1] = pick(["", "", "，", "。"])
                if n > 6 and chance() < .38:
                    k = rng.randrange(1, n-2)
                    del clone[k:k+rng.randint(1, 2)]
                if n > 4 and chance() < .15:
                    clone.append([pick("了的啊"), "。", DELETE, ""])
                if n < 7 and chance() < .15:
                    clone = clone + [x.copy() for x in clone]
                row[i:i] = clone
            if chance() < .39:
                loc = pick([0, rng.randrange(len(row))])
                filler = pick(["呃", "嗯", "嗯嗯", "额", "呃呃", "嗯那个", "呃就是", "嗯这个"])
                noise = [[x, "", DELETE, ""] for x in filler]
                noise[-1][1] = pick(["，", "", "。"])
                row[loc:loc] = noise
            aligned.extend(row)
        drop = pick([0, 0, .08, .16, .35, .65, 1])
        for token in aligned:
            if chance() < drop:
                token[1] = ""
            if chance() < .02:
                token[1] = pick(["。", "，", "？"])
        aligned = aligned[:144]
        key = tuple((x, y) for x, y, _, _ in aligned)
        if key and key not in reserved:
            reserved.add(key)
            yield aligned


def encode(rows, vocab, actions):
    x, observed, edit, target = zip(*rows)
    inputs, punct = features(x, observed, vocab)
    return [inputs, punct, [actions.get(c, 0) for c in edit],
            [MARKS.index(mark) if tag != DELETE else -100 for mark, tag in zip(target, edit)]]
