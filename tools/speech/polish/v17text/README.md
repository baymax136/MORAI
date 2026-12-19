# MORAI-Polish 1.7 纯文字增强版

用于中文听写稿的本地候选版。旧版可继续使用。请逐处核对补字、数字、人名和动作对象，尤其留意上文出现过相似词的句子。

## 本机试用

运行交付目录下的 `MORAI-Polish.exe`。粘贴文字后按 Ctrl + Enter。原稿保留在左侧，右侧可逐项查看并撤销修改。清空后可载入漏字或改口示例。窗口使用同一台机器已安装的 Python、ONNX Runtime 和 PyTorch，首次启动需加载模型。

| 选择 | 处理范围 |
| --- | --- |
| 保真模式（默认） | 同音、语境、连续漏字。保留说话人改口过程 |
| 保真模式 + 只留明确改口后的值 | 只处理明确改口，暂停其他补字和纠错。多次改口、隐含否定和省略对象需要人工检查 |
| 取消保真模式 | 沿用旧的段落整理功能，可删重说和语气词 |

## 可移植模型

解压模型 ZIP 到独立目录，进入该目录。使用 Python 3.11，依赖 NumPy 和 onnxruntime。CUDA 模式另需可用的 CUDA 版 PyTorch。本机验证版本为 NumPy 1.26.4、ONNX Runtime 1.23.2 和 PyTorch 2.7.1+cu126。模型包不包含 ASR、语音录制程序、Python、商业对照程序、样本或驱动。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
'那台全机一直没有排水。' | python -X utf8 polish_text.py --backend cpu
'会议定在周二，不对，周三。' | python -X utf8 polish_text.py --explicit
'"窗前那棵银杏树又长出新牙了。"' | python -X utf8 polish_text.py --backend cuda --jsonl
python -B verify_release.py
python -B verify.py .
```

普通模式按整个 UTF-8 输入处理。批处理用 `--jsonl`，每行一个 JSON 字符串，响应含 text、trace 和 device。显式 `--backend cuda` 会检查 CUDA 是否可用。默认 `auto` 允许 CPU。纯改口是确定性的文本处理，不依赖 GPU。若需要旧段落整理可用 `--tidy`。

```python
from pathlib import Path
from release17 import Editor, revise

root = Path(".")
model = root / "model" if (root / "model" / "generator.json").exists() else root
editor = Editor(model, threads=4, backend="auto")
fixed, trace = editor.analyze("她正在用显察细胞。")
last, trace = revise(editor, "会议定在周二，不对，周三。")
```

请选择 `release17.py` 和 `polish_text.py`。保留的 `text17.py`、`spoken17.py` 及中间策略用于复现先前结果。可移植包内推理文件平铺，本机交付目录的底层文件在 `model` 中。

## 体积与限制

五份推理图、布局和恢复权重合计 **244,927,404 字节**，与旧 1.7 逐文件等长。字典、代码、训练检查点、运行环境和压缩包不计入这个口径。当前恢复头含 1,626,126 个参数，本轮更新其中 291,145 个。未增加第二套语言模型。

纯文本缺少声音、时间戳和备选转写。上下文不足时，候选可能缺失或猜错。新增保真分支主要面向 7 至 86 字左右的短句。旧式段落整理不代表本轮默认成绩。默认保真仍可能扩写合法短语。主动改口仍会漏掉跨句、带条件或同时改多个值的表达。请勿直接用输出替换高风险指令、金额或身份信息。

训练复现见 [REPRODUCE.md](REPRODUCE.md)。交付目录另附 `report.md`、`release.html`、历次测试 JSON 与校验文件。
