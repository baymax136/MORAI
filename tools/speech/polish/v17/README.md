# MORAI-Polish 1.7

本地中文听写后处理器。默认优先保留原话，可选择整理口语、处理明确改口或结合原始录音复听。原声缺失时，无法可靠判断漏掉的多字短语。涉及人名、金额、时间、否定和指令时，请核对原始听写。

## 在这台 Windows 电脑上试用

运行交付目录的 `MORAI-Polish.exe`，粘贴文字后按 Ctrl + Enter。浅红色标出原文，浅绿色标出改后内容，可逐处还原。

- **保真模式**默认开启。先用它检查同音字、明显缺字和犹豫音。取消勾选可整理重说、重复和部分改口，可能删去说话过程。
- **只留明确改口后的值**需要主动勾选。它只处理能对齐的新旧值。输入“到站提醒设在十点一刻，说错了，十点半，提醒两次。”可检查更正效果。多次改口和涉及引述的句子可能仍会保留原文。
- **导入 WAV** 在左侧留空时使用。在本机切段，用已安装的 Qwen3-ASR 0.6B 重新转写并复听。支持 0.3 至 300 秒、8 至 96 kHz、单声道或双声道的 WAV。不会开启麦克风。这个入口有额外的识别耗时，未开启实验性的已知断流策略。
- **原声补漏** 适用于采集端保有完整原声、第一次转写已知断流的情况。保持保真模式，关闭改口选项，粘贴一行 5 至 128 字的受损短句。点击“原声补漏”，选择“中间断流”或“结尾截断”，再选同一句完整原声，最长 16 秒。窗口会先做粗略的错配检查，再尝试追加恢复。左侧仍为输入稿。候选可能多插字，核对后再复制。缺少完整原声时请勿使用此项。

试用窗口依赖本机已有的 Python、ONNX Runtime 和 PyTorch 环境。WAV 功能还依赖 Node、项目依赖、ASR 和交付目录的 `audio-local.json`。仓库或 Node 移动后请用 `build17.ps1` 重新生成。命令行试用器 `MORAI-Polish.cmd` 沿用旧版整理模式。要在命令行使用保真模式，请使用下面的模型入口。

## Python 模型包

ZIP 根目录是独立推理目录，先解压，再在该目录执行。CPU 可用 Python 3.11、NumPy 1.26.4、ONNX Runtime 1.23.2。可选的 CUDA 路径需要带 CUDA 的 PyTorch，本机验证版本为 2.7.1+cu126。运行模型不会下载文件。ZIP 不含试用程序、运行时、ASR 或任何录音。配套的 safetensors 文件只含恢复层，独立推理需要整个模型包。

```powershell
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'从地站出来再往前走。' | python -B -X utf8 seventeenth.py --backend auto
python -B -X utf8 verify.py
```

```python
from pathlib import Path
from seventeenth import Editor

editor = Editor(Path("."), threads=4, backend="auto")
editor.warm()
editor.semantic.load()
print(editor.semantic.provider.name)
print(editor.analyze("我们准备去博参观"))
print(editor.analyze("这次要保留 MORAI-Polish 1.7。", terms=["MORAI-Polish"]))
```

在本机交付目录执行时把模型路径换成 `Path("model")`，并将该目录加入 Python 搜索路径。建议在一个进程内复用编辑器。auto 可回退至 CPU，cpu 强制 ONNX Runtime，cuda 要求 GPU 可用。CUDA 加速上下文模型，早期模型和保护逻辑仍有 CPU 开销。不同后端可能产生少量差异。

`seventeenth.py --jsonl` 逐行接收 UTF-8 JSON，输出 text 和 stats。必填 text，可选 terms、segments、pcm16、reviews。加 `--tidy` 关闭默认保真。直接调用时，可用 `editor.analyze(text, faithful=False)`，或导入 `revision17.revise(editor, text)` 单独启用明确改口。要整理多段粘贴内容，可用 `document17.Editor`。

## 原声复听

1. 用 `editor.plan(segments)` 选出可疑片段，默认最多 3 个、合计约 14.5 秒。单个短片段可指定 full=True。JSONL 对应请求字段为 planOnly、segments 和 full。
2. segments 中每项给出 text、start、end，时间为毫秒。pcm 是完整的 16 kHz 单声道有符号小端 PCM16 字节，JSONL 的 pcm16 使用 Base64。用 `acoustics13.mjs` 的 alternatives 在相应原声区间产生两次复听。reviews.acoustic 每项含片段下标 i、区间与 PCM 的 SHA-256 标识 id、两条候选 heard。两次复听可能同错。
3. 调用 `editor.analyze(text, segments=segments, pcm=pcm, reviews=reviews)`。仅在采集端确知首次解码断流且仍有完整原声时，才在对应片段增加 `truncated=True` 和 `loss="internal"` 或 `loss="tail"`。未收到原声、区间错位、证据过期或保护条件触发时，复听修复会被限制。
4. **可选实验**。对单个已确认断流的短句，可用 `recapture17.analyze(editor, text, part, pcm, reviews)` 召回更长的共同片段，最多追加一处。它可能多插字，请保留原稿供核对。`recapture17.consensus_draft(text, part, pcm, reviews)` 只提供整段复听候选供人工比对，不能据此自动替换名字、指令或数字。

## 模型及复验

复用 1.6 的上下文图、整理器和词音索引。新增 690,250 个参数，用于比较局部修改前后和预测漏字长度。新旧恢复层共 1,626,126 个参数，以 FP16 存储。模型及布局共 244,927,404 字节，1.6 为 245,416,096 字节。口径不含词表、代码、运行时、ASR、显存或训练检查点。

完整训练、语料生成与评测命令见 [REPRODUCE.md](REPRODUCE.md)。复现训练需完整 MORAI 仓库和 1.6 交付目录。ZIP 中 recipe 保留本次和早期的构建脚本，SHA256SUMS.txt 列出包内文件校验值。来源和许可见 [NOTICE.txt](NOTICE.txt)。
