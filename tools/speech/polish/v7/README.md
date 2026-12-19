# MORAI-Polish 0.7

中文听写整理的独立试用版。保留既有 ASR，输入完成的识别稿，可选附带分段或逐词时间信息以及单声道 16 kHz PCM。文字、时间和声音都在本机处理。建议保留原文和撤销入口，用户确认之后再采用改稿。不要用它触发自动操作。

## 本机试用

在 `D:\MORAI-Models\morai-polish-07` 下启动 `MORAI-Polish.exe`，粘贴听写稿，按 Ctrl + Enter。点“查看改动”和“还原此处”可逐段检查。界面仅提供文字试用，右上角会标出快速整理或生成复核。窗口和同目录命令行复用现有的 `open-speech\runtime\python` 和 `morai-polish\runtime`，无需联网。网页 `review.html` 可离线查看 160 份自编测试结果。没有改动原有 Windows 客户端、安卓安装包或默认识别模型。

## 独立运行

ZIP 解压后在根目录操作，建议 Python 3.11。Windows PowerShell 使用 UTF-8 输入。推理依赖可单独安装，训练依赖不参与日常推理。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'我在，我在等，我在等他回复。' | python -B -X utf8 engine.py
python -B -X utf8 verify.py
'{"text":"我在等，我在等他回复。","segments":[{"text":"我在等，","start":0,"end":780},{"text":"我在等他回复。","start":1050,"end":2640}]}' | python -B -X utf8 engine.py --jsonl
```

从源代码目录运行 `engine.py` 时请显式传入 `--model` 路径，并将 `tools/speech/polish` 加入 PYTHONPATH。入口为 `engine.py`，同目录的 `polish.py` 是 0.6 快速整理器。

```python
from pathlib import Path
from engine import Editor

editor = Editor(Path("."), threads=4)
# 供文本调用。第一次遇到复杂句时会加载生成器，可在空闲时调用 editor.warm()
print(editor.polish("你先把那扇，你先把那扇窗户关上再走。"))

# 对接识别器时保留同一条录音上的绝对时间
def finish(segments, pcm16le=None):
    draft = " ".join(item["text"] for item in segments)
    return editor.analyze(draft, segments=segments, pcm=pcm16le)
```

- `segments` 的每个元素包含 `text`、`start`、`end`，时间单位为毫秒。输入与时间轴的文字顺序需一致。PCM 为可选的原始小端有符号 16 位字节串。不要传入带 WAV 文件头的内容。没有 PCM 时仍可使用已有时标。JSONL 入口只收文字和时标。
- 先使用实际分段边界。根据 PCM 每 10 毫秒的能量估算段内停顿，映射到邻近词或标点。段内估算存在误差，不能代替逐词强制对齐。缺失时标与测到零间隔使用不同编码。间隔至少 3.5 秒后重提相同短语时，优先分开保留两段。对于相邻短段的前缀重合，还检查截止前 100 毫秒的音量、实际间隔、后一段是否更完整，以及数字和否定等风险信号。
- `analyze` 返回建议稿及统计。`boundaries` 是使用的分段或逐词间隔个数，`estimated` 是段内估算个数。`generated` 是调用生成器的文本块数，`joined` 为提前合并的截断片段数。`dropped` 和 `replaced` 统计通过局部检查的建议数，最终仍可能被全句校验拦住。`badTiming` 表示时标不匹配，按纯文本处理。`fallback` 表示生成器异常回退。未发生的事件可能省略。
- 生成模型自回归输出需要改动的起止位置和替换字符。只接受有上下文支持的局部改动，最后交给原快速整理器复核。支持删除和受限词组替换，不自由续写。时间或音量不单独决定删除。说话人分离、背景视频降噪和 ASR 漏掉的内容都需要前级处理。数字、指令、强调性重复仍需人工检查。
- 4 份权重共 252,498,380 字节。其中 0.6 的两份权重采用 INT8 存储，0.7 的编码器和生成解码器按 FP32 导出。另有少量词表和脚本。运行时、训练检查点、ASR 和对照模型单独计量。

## 训练来源

[Google mT5-small 权重](https://huggingface.co/google/mt5-small/tree/73fb5dbe4756edadc8fbe8c769b0a109493acf7a)和[上游实现](https://github.com/google-research/multilingual-t5)使用 Apache 2.0。新代码采用 MIT。原底座使用 mC4，数据来源是公开网页，未逐项核查原始网页权利。上游语料说明及许可不等于对所有来源的权利保证。[FLEURS 简体中文](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)采用 CC BY 4.0。详见 NOTICE.txt 及随附许可。

0.7 继承 0.6 的八层 mT5 编码器和词表，使用原版 mT5 的八层解码器和交叉注意力，重新训练位置指针和 283 个输出符号的生成头。训练包含生成的同音异义正反例、犹豫、重复片段、主动改口、停顿特征和公开训练音频构造的 ASR 错稿。第二阶段有 65 条训练音频通过严格重说对齐，另有 9 条开发样本。时间特征训练包含模拟停顿，真实音频能量分析在推理端运行。没有使用个人留样、用户的朗读参考稿或说吧输出更新权重。

## 复现

需要仓库中的语音和 TTS 依赖、已校验的 0.6 训练检查点及模型、上游 mT5-small、FLEURS、Qwen3-ASR 0.6B INT8 和支持 BF16 的 GPU。本机用 Python 3.11、PyTorch 2.7.1 + CUDA 12.6。训练源在 `tools/speech/polish/v7`。ZIP 的 `recipe` 是训练与测试源码快照，音频相关 Node 模块仍由项目仓库提供。请在仓库根目录用独立临时目录运行下列指令。请勿覆盖已有的版本目录。

```powershell
$w=Join-Path D:\Temp ("morai-rebuild07-"+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w
$env:TEMP=$env:TMP=$w
$env:PIP_CACHE_DIR="$w\pip"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:TORCH_HOME="$w\torch"
$src=Join-Path $pwd 'tools\speech\polish'
$env:PYTHONPATH="$src\v7;$src"
$prev='D:\MORAI-Models\morai-polish-06'
python -m pip install torch==2.7.1 --index-url https://download.pytorch.org/whl/cu126
python -m pip install -r "$src\requirements.txt" soundfile
python -B -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True)"
foreach ($part in 'dev','train') {
    python -B "$src\recordings.py" $w $part
    python -B "$src\interrupt6.py" $w $part
    node "$src\decode-field.mjs" "$w\break-$part" "--break-$part"
}
python -B "$src\v7\fit.py" $w $prev
python -B "$src\v7\fit.py" $w $prev --audio
foreach ($stage in 'language','audio') {
    python -B "$src\v7\convert.py" $w $prev "$w\candidate-$stage" --stage $stage
    python -B "$src\v7\development.py" "$w\candidate-$stage" $prev $w "$w\dev-$stage.json"
}
$model="$w\candidate-audio"
python -B "$src\v7\verify.py" $model
python -B "$src\v7\development.py" $model $prev $w "$w\stress.json" --stress
```

个人留样独立于训练。`v7/replay.mjs` 仅在授权样本及指纹匹配时运行，使用 `--reference -` 从标准输入接收参考稿，参数还需提供 `--expect`、`--python`、`--packages`、`--model`、`--bin`、`--sayit` 与 `--report`。留样位于原客户端临时目录，回放时需使用该目录。个人报告只保留汇总。

## 公共横向对照

需另备解压的说吧 2.2.1、SayIt-Polish v2.2 4B Q4_K_M 及 Kokoro。包内没有对照模型和二进制程序。固定同一份识别稿，4B 使用听写模式，推理时不提供参考答案。权重和工作进程散列由 `compare.py` 校验。以下命令延续上面的复现环境。所有评测完成后清理自己创建的临时目录。

```powershell
$bin='D:\Temp\sayit'
$say='D:\MORAI-Models\sayit'
python -B "$src\field.py" "$w\field"
python -B "$src\field.py" "$w\field" --remaining
node "$src\decode-field.mjs" "$w\field"
node "$src\decode-field.mjs" "$w\field\remaining" --remaining
python -B "$src\recordings.py" $w test
python -B "$src\interrupt6.py" $w test
node "$src\decode-field.mjs" "$w\break-test" --break-test
foreach ($kind in 'paired','follow','new') {
    node "$src\v7\voice.mjs" $w $kind
}
foreach ($name in 'text','voice','field','break','paired','follow') {
    python -B "$src\v7\benchmark.py" $w $prev $model $bin $say $w $name --collect
    python -B "$src\v7\benchmark.py" $w $prev $model $bin $say $w $name
}
```

固定的检验文件记录了本机 0.6 权重指纹。更换 CUDA、运行库、ASR 或合成器可能影响训练及评测的可复现性。
