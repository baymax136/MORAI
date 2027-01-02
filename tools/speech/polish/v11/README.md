# MORAI-Polish 1.1

中文听写整理的独立试用版。保留既有 ASR，输入完成的识别稿，可选附带分段或逐词时间信息以及单声道 16 kHz PCM。文字、时间和声音都在本机处理。建议保留原文和撤销入口，用户确认之后再采用改稿。不要用它触发自动操作。

## 本机试用

在 `D:\MORAI-Models\morai-polish-11` 下启动 `MORAI-Polish.exe`，粘贴听写稿，按 Ctrl + Enter。点“查看改动”和“还原此处”可逐段检查。界面仅提供文字试用，右上角会标出快速整理或生成复核。`document11.Editor` 对粘贴的多句文稿逐段定位“保持原样”要求，带时标的听写统一使用 `eleventh.Editor`。窗口和同目录命令行复用现有的 `open-speech\runtime\python` 和 `morai-polish\runtime`，无需联网。网页 `review.html` 可离线查看 176 份自编文本和合成语音的逐句对照，以及真实录音汇总。没有改动原有 Windows 客户端、安卓安装包或默认识别模型。

## 独立运行

ZIP 解压后在根目录操作，建议 Python 3.11。Windows PowerShell 使用 UTF-8 输入。推理依赖可单独安装，训练依赖不参与日常推理。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'我在，我在等，我在等他回复。' | python -B -X utf8 eleventh.py
python -B -X utf8 verify.py
'{"text":"我在等，我在等他回复。","segments":[{"text":"我在等，","start":0,"end":780},{"text":"我在等他回复。","start":1050,"end":2640}]}' | python -B -X utf8 eleventh.py --jsonl
```

从源代码目录运行 `eleventh.py` 时请显式传入 `--model` 路径，并将 `tools/speech/polish/v10`、`tools/speech/polish/v9`、`tools/speech/polish/v8`、`tools/speech/polish/v7` 和 `tools/speech/polish` 加入 PYTHONPATH。入口为 `eleventh.py`，同目录的 `polish.py` 是 0.6 快速整理器。

```python
from pathlib import Path
from eleventh import Editor

editor = Editor(Path("."), threads=4)
# 供文本调用。第一次遇到复杂句时会加载生成器，可在空闲时调用 editor.warm()
print(editor.polish("你先把那扇，你先把那扇窗户关上再走。"))

# 对接识别器时保留同一条录音上的绝对时间
def finish(segments, pcm16le=None):
    draft = " ".join(item["text"] for item in segments)
    return editor.analyze(draft, segments=segments, pcm=pcm16le)
```

- `segments` 的每个元素包含 `text`、`start`、`end`，时间单位为毫秒。输入与时间轴的文字顺序需一致。PCM 为可选的原始小端有符号 16 位字节串。不要传入带 WAV 文件头的内容。没有 PCM 时仍可使用已有时标。JSONL 入口也可选传入 `pcm16` 的 Base64 内容和 `reviews` 对象。
- 先使用实际分段边界。根据 PCM 每 10 毫秒的能量估算段内停顿，映射到邻近词或标点。段内估算存在误差，不能代替逐词强制对齐。缺失时标与测到零间隔使用不同编码。间隔至少 3.5 秒后重提相同短语时，优先分开保留两段。对于相邻短段的前缀重合，还检查截止前 100 毫秒的音量、实际间隔、后一段是否更完整，以及数字和否定等风险信号。
- `analyze` 返回建议稿及统计。`boundaries` 是使用的分段或逐词间隔个数，`estimated` 是段内估算个数。`generated` 是调用生成器的文本块数，`joined` 为提前合并的截断片段数。`dropped` 和 `replaced` 统计通过局部检查的建议数，最终仍可能被全句校验拦住。`badTiming` 表示时标不匹配，按纯文本处理。`fallback` 表示生成器异常回退。未发生的事件可能省略。
- 生成模型自回归输出需要改动的起止位置和替换字符。只接受有上下文支持的局部改动，最后交给原快速整理器复核。支持删除和受限词组替换，不自由续写。时间或音量不单独决定删除。说话人分离、背景视频降噪和 ASR 漏掉的内容都需要前级处理。数字、指令、强调性重复仍需人工检查。
- 4 份权重共 252,498,380 字节。其中 0.6 的两份权重采用 INT8 存储，1.1 的编码器和生成解码器按 FP32 导出。另有少量词表和脚本。运行时、训练检查点、ASR 和对照模型单独计量。

## 训练来源与改动

[Google mT5-small 权重](https://huggingface.co/google/mt5-small/tree/73fb5dbe4756edadc8fbe8c769b0a109493acf7a)和[上游实现](https://github.com/google-research/multilingual-t5)使用 Apache 2.0。新增代码采用 MIT，ASCEND 标注偏移采用 CC BY-SA 4.0。原底座使用 mC4，数据来源是公开网页，未逐项核查原始网页权利。上游语料说明及许可不等于对所有来源的权利保证。[FLEURS 简体中文](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)采用 CC BY 4.0。详见 NOTICE.txt 及随附许可。

继续微调 1.0 的生成器，保留两份快速模型和原语音识别器。[ASCEND 自然对话](https://huggingface.co/datasets/CAiRE/ASCEND) 只使用训练分区中排除了 9、16 两位说话人的数据。第一阶段用 1,256 条录音的文字，其中 204 条补标删除位置、69 条补标应保留原话。这 273 条重新标注与以前的自动挖掘部分重合。第二阶段加入 295 条对齐的实际转写和停顿信息，其中 195 条带纠错标签、100 条用于保留。两阶段共使用 16 位说话人、1,278 条不同录音对应的数据。543 条不同录音有至少一个删除位置，其中有自动挖掘的标签。训练包含人工合成的中断和改口、正常接话的反例以及旧任务数据。未使用个人留样、测试参考稿或说吧输出训练。

`labels11.py` 和 `session11.py` 记录按原始语料字符位置标注的删除范围，派生标注沿用 CC BY-SA 4.0。音频与全文从上游单独获取。参见 `NOTICE.txt`。训练损失额外比较一句话内相同词元的删除和保留位置，鼓励模型区分中断片段与后来的完整表达。在时间或数字不确定时需保留原稿供核对。

生成器输出和逐词标签分别给出待修改范围，程序还会检查前后两次说法的主体、增加的限定词、停顿、否定和重复意图。`expandedRestart`、`filledRestart`、`resume` 和 `paraphrase` 记录提议移除的口误。`series` 记录识别到连续改口的文本块数。`revision` 记录提议合并的范围。字符替换提交前还要通过关键动作检查，统计并不一定等于实际改动数。文字和声学相似都不足以证明两句来自同一个人。请仔细核对姓名、日期、数量、授权和重要操作。

## 跨段复听

遇到两次转写开头只有部分相同的情况，先将同一处音频拼接复听，再用短时倒谱特征做动态时间规整，比较前一段和后一段的开头。额外检查不使用新的神经网络。高相似度不保证说话人相同。音量偏小、连续说话、方言或主讲人和背景音重叠时，仍可能漏掉重说。

在应用里持有原始音频时，可将 `bridge10.mjs` 的 `recheck` 函数接在现有本地识别器后。第三个参数接收 Float32Array，返回转写字符串或对应的 Promise。回传的 `reviews` 与同一份 PCM 和未改动的分段一起传给 `editor.analyze`。旧识别稿或旧波形的复听记录会因摘要不符而失效。

```js
import {recheck} from './bridge10.mjs';
const reviews = await recheck(segments, pcm, x => recognizer.decode(x), {
  limit: 5, budgetMs: 6500
});
```

每个候选接缝最多取前 5.3 秒和后 6.2 秒，间隔压缩到最多 150 毫秒。常规最多复听 5 处，超时或失败时停止发起新请求。已启动的底层识别可能继续运行，迟到的结果不会写回。`listened` 记录参与判断的接缝，`rejoined` 为原判断接受的接缝数，后续可能仍被拦截。`acousticChecks` 统计增加的频谱对齐检查，`confirmedRestart` 统计经两次发音及联合复听证实的重说，`keptTurns` 记录禁止后续文字去重跨越的接话边界，`extraJoins` 统计新增合并，`joined` 统计实际应用的合并。只允许删掉已有的重说残片，复听文本不会替换整段。数字、否定和敏感操作受保护。中断在指示词、介词等未完片段时，若复听逐字印证了重复开头和后续内容，允许合并完全相同的否定短语，保留后一次完整否定。对于包含“一”的常见量词短语也会检查重复，涉及数值的内容仍需核对。没有新证据时保留普通整理路径。离线跑分给复听更长预算，用于测量效果上限。

可在 MORAI 仓库根目录对本机的分段 JSON 数组与单声道裸 PCM 文件做端到端测试。此入口使用已安装的 Qwen3-ASR，不需要说吧。`$parts` 和 `$raw` 是本地文件路径。

```powershell
$homeDir='D:\MORAI-Models'
node tools/speech/polish/v11/listen11.mjs --model "$homeDir\morai-polish-11\model" --python "$homeDir\open-speech\runtime\python\python.exe" --packages "$homeDir\morai-polish\runtime" --segments $parts --pcm $raw
node --test tools/speech/polish/v10/bridge.test.mjs
```

## 复现

需要仓库中的语音和 TTS 依赖、ASCEND 普通话语料、已校验的 1.0 训练检查点、历史 text.json、voice.json、pairs.json 及模型、FLEURS、Qwen3-ASR 0.6B INT8 和支持 BF16 的 GPU。本机用 Python 3.11、PyTorch 2.7.1 + CUDA 12.6。训练源在 `tools/speech/polish/v11`。ZIP 的 `recipe` 是训练与测试源码快照，音频相关 Node 模块仍由项目仓库提供。请用 PowerShell 7 在仓库根目录用独立临时目录运行下列指令。请勿覆盖已有的版本目录。

```powershell
$w=Join-Path D:\Temp ("morai-rebuild11-"+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w
$env:TEMP=$env:TMP=$w
$env:PIP_CACHE_DIR="$w\pip"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:TORCH_HOME="$w\torch"
$src=Join-Path $pwd 'tools\speech\polish'
$env:PYTHONPATH="$src\v11;$src\v10;$src\v9;$src\v8;$src\v7;$src"
$prev='D:\MORAI-Models\morai-polish-10'
python -m pip install torch==2.7.1 --index-url https://download.pytorch.org/whl/cu126
python -m pip install -r "$src\requirements.txt" soundfile pyarrow==20.0.0
python -B -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
python -B "$src\v10\conversations.py" $w
python -B "$src\v9\talk.py" $w
node "$src\v10\record10.mjs" $w talk
foreach ($i in 0,1,2) {
    python -B "$src\v10\harvest.py" $w $i
    node "$src\v10\record10.mjs" $w "live$i"
}
python -B "$src\v10\fieldtalk.py" $w
node "$src\v10\record10.mjs" $w fieldtalk
python -B "$src\v11\labels11.py" $w
node "$src\v11\record11.mjs" $w focus11
python -B "$src\v11\train11.py" $w $prev
python -B "$src\v11\train11.py" $w $prev --audio
foreach ($stage in 'language','audio') {
    python -B "$src\v11\export11.py" $w $prev "$w\$stage" --stage $stage
    python -B "$src\v11\choose11.py" "$w\$stage" $prev $w "$w\choose-$stage.json"
    python -B "$src\v11\choose11.py" "$w\$stage" $prev $w "$w\stress-$stage.json" --stress
    python -B "$src\v11\verify.py" "$w\$stage" 2>&1 | Tee-Object "$w\verify-$stage.log"
}
python -B "$src\v11\freeze11.py" $w $prev "$w\release"
python -B "$src\v11\preview.py" "$w\release"
python -B "$src\v11\package.py" "$w\release"
$model="$w\release\model"
```

个人留样独立于训练。`v11/replay11.mjs` 仅在授权样本及指纹匹配时运行，使用 `--reference -` 从标准输入接收参考稿，参数还需提供 `--expect`、`--python`、`--packages`、`--previous`（1.0 模型目录）、`--model`、`--bin`、`--sayit` 与 `--report`。留样位于原客户端临时目录，回放时需使用该目录。个人报告只保留汇总。

## 公共横向对照

`text` 和 `voice` 对同一组 64 条新题分别采用文本和合成后转写的输入。`pairs` 将 48 对上下段分别合成，保留段间停顿。`manual` 和 `natural` 使用同一批 64 条自然对话，分别输入逐字稿和实际 ASR。评测目标只标出希望删除的口误，主观标注并非 ASCEND 官方答案。相同样本的不同输入不能作为独立样本合计。对照模型只接收识别稿，MORAI 的音频路径另有分段时间和本机复听信息。

需另备解压的说吧 2.2.1、SayIt-Polish v2.2 4B Q4_K_M 及 Kokoro。包内没有对照模型和二进制程序。固定同一份识别稿，4B 使用听写模式，推理时不提供参考答案。权重和工作进程散列由 `compare.py` 校验。以下命令延续上面的复现环境。所有评测完成后清理自己创建的临时目录。

```powershell
$bin='D:\Temp\sayit'
$say='D:\MORAI-Models\sayit'
python -B "$src\v11\session11.py" $w
foreach ($kind in 'session11','voice','pairs') {
    node "$src\v11\record11.mjs" $w $kind
}
foreach ($name in 'text','voice','manual','natural','pairs') {
    python -B "$src\v11\bench11.py" $w $prev $model $bin $say $w $name --collect
    python -B "$src\v11\bench11.py" $w $prev $model $bin $say "$w\release" $name
}
python -B "$src\v11\ablate11.py" $w $prev "$w\release"
python -B "$src\v11\separation11.py" $w "$w\release"
python -B "$src\v11\choices11.py" "$w\release"
python -B "$src\v11\latency11.py" "$w\release" $prev $bin $say
python -B "$src\v11\control11.py" $w "$w\release" $bin $say
```

`ablate11.py` 使用相同的时标、初稿、复听和 1.1 处理逻辑，仅切换 1.0 与 1.1 的生成模型权重。程序核验快速整理模型、词表及输入指纹，逐组重新计算成绩，结果保存在 `ablation.json`。`separation11.py` 重建两阶段的语料编号，按说话人编号和完整 PCM 摘要复核训练与测试的隔离。候选池预转写时包含留出说话人的录音，生成训练样本前已跳过。`choices11.py` 额外按原始题目的三次取值统计最后一个候选是否唯一出现。这个统计独立于推理，不检查整句含义。`latency11.py` 用同一批 64 句再跑一次热启动计时。`compare.py` 默认沿用 1.0 的强制听写模板，`target_lang` 为“英文”。`control11.py` 只改该字段为“中文”，重跑说吧 4B 并记录差异。个人对照可用 `replay11.mjs --target-lang 中文` 加上原有参数，另存比较结果。运行 `node tools/speech/polish/v11/review.mjs "$w\release"` 可将五组结果和已生成的个人对比汇总编译为离线页面。
