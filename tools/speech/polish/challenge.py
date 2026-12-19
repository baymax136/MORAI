"""Independent hand-written text challenges. Do not use these for training."""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re

from compare import PACKS, sayit
from polish import Editor

# These are written inputs, not audio, and have multiple possible phrasings.
CASES = [
    ("重说", "厨房的灯厨房的灯要到晚上再开。", "厨房的灯要到晚上再开。"),
    ("重说", "我正打算。我正打算预约体检。", "我正打算预约体检。"),
    ("重说", "麻烦确认一下这个，这个座位靠不靠窗？", "麻烦确认一下这个座位靠不靠窗？"),
    ("重说", "明天上午我们，明天上午我们要去郊外散步。", "明天上午我们要去郊外散步。"),
    ("重说", "嗯，麻烦看一下扶梯在哪里？", "麻烦看一下扶梯在哪里？"),
    ("重说", "我等一会儿，我等一会儿就到车站。", "我等一会儿就到车站。"),
    ("改口", "把窗帘换成米色，不对，换成咖色。", "把窗帘换成咖色。"),
    ("改口", "帮我把收件城市改为西安，说错了，改为南京。", "帮我把收件城市改为南京。"),
    ("改口", "他后天来，哦不，是下周才来。", "他下周才来。"),
    ("改口", "把交付日设为周五，不对，设为周二。", "把交付日设为周二。"),
    ("改口", "请把音轨调成静音，我是说调成环绕声。", "请把音轨调成环绕声。"),
    ("改口", "我想喝绿茶，改一下，我想喝红茶。", "我想喝红茶。"),
    ("同音", "那台服务期的端口被占用了。", "那台服务器的端口被占用了。"),
    ("同音", "你收到退款消西了吗？", "你收到退款消息了吗？"),
    ("同音", "请把项目说名放在首页。", "请把项目说明放在首页。"),
    ("同音", "请关掉首页的确认按纽。", "请关掉首页的确认按钮。"),
    ("同音", "这里的网洛有点慢。", "这里的网络有点慢。"),
    ("同音", "这里的权限配制还需要复查。", "这里的权限配置还需要复查。"),
    ("保真", "补丁 v5.12.7 仅适用于 macOS 15.1。", None),
    ("保真", "请不要取消订单，也不必退款。", None),
    ("保真", "下个服务区有充电站，别错过了。", None),
    ("保真", "等一等，等一等！", None),
    ("保真", "重点是安全，安全无小事。", None),
    ("保真", "本周增幅是 14%，去年同期是 18%。", None),
    ("保真", "密钥不要发给我，请把接口说明发给我。", None),
    ("保真", "周三和周四我都在，哪一天来都行。", None),
    ("保真", "组长说的办法不对，先不要照做。", None),
    ("保真", "把接收地址改成 test+qa@example.org。", None),
    ("保真", "不要把 WebRTC 改成 WebSocket。", None),
    ("保真", "上课时请登录平台重置密码。", None),
]


def compact(s):
    return re.sub(r"[\s，。、！？；：,?!;:]|(?<!\d)\.|\.(?!\d)", "", s)


def evaluate(outputs):
    counts = defaultdict(lambda: [0, 0])
    wrong = []
    for i, (category, text, gold) in enumerate(CASES):
        match = compact(outputs[str(i)]["text"]) == compact(gold or text)
        if not match:
            wrong.append(i+1)
        counts[category][0] += match
        counts[category][1] += 1
    return dict(categories=counts, missed=wrong)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    for key in ["model", "bin", "sayit", "report"]:
        parser.add_argument("--" + key, type=Path, required=True)
    args = parser.parse_args()
    args.repeat = 1
    drafts = {str(i): text for i, (_, text, _) in enumerate(CASES)}
    editor = Editor(args.model)
    results = {"MORAI": evaluate({k: {"text": editor.polish(text)} for k, text in drafts.items()})}
    for name in PACKS:
        results[name] = evaluate(sayit(args, name, drafts)[0])
    print(json.dumps(results, ensure_ascii=False))
    args.report.write_text(json.dumps(results, indent=2, ensure_ascii=False), "utf8")
