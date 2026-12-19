# MORAI-Polish 0.9

中文听写整理的独立试用版。保留既有 ASR，输入完成的识别稿，可选附带分段或逐词时间信息以及单声道 16 kHz PCM。文字、时间和声音都在本机处理。建议保留原文和撤销入口，用户确认之后再采用改稿。不要用它触发自动操作。

## 本机试用

在 `D:\MORAI-Models\morai-polish-09` 下启动 `MORAI-Polish.exe`，粘贴听写稿，按 Ctrl + Enter。点“查看改动”和“还原此处”可逐段检查。界面仅提供文字试用，右上角会标出快速整理或生成复核。`document9.Editor` 对粘贴的多句文稿逐段定位“保持原样”要求，带时标的听写统一使用 `ninth.Editor`。窗口和同目录命令行复用现有的 `open-speech\runtime\python` 和 `morai-polish\runtime`，无需联网。网页 `review.html` 可离线查看 200 份自编文本和合成语音的逐句对照，以及真实录音汇总。没有改动原有 Windows 客户端、安卓安装包或默认识别模型。

## 独立运行

ZIP 解压后在根目录操作，建议 Python 3.11。Windows PowerShell 使用 UTF-8 输入。推理依赖可单独安装，训练依赖不参与日常推理。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'我在，我在等，我在等他回复。' | python -B -X utf8 ninth.py
python -B -X utf8 verify.py
'{"text":"我在等，我在等他回复。","segments":[{"text":"我在等，","start":0,"end":780},{"text":"我在等他回复。","start":1050,"end":2640}]}' | python -B -X utf8 ninth.py --jsonl
```

从源代码目录运行 `ninth.py` 时请显式传入 `--model` 路径，并将 `tools/speech/polish/v8`、`tools/speech/polish/v7` 和 `tools/speech/polish` 加入 PYTHONPATH。入口为 `ninth.py`，同目录的 `polish.py` 是 0.6 快速整理器。

```python
from pathlib import Path
from ninth import Editor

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
- 4 份权重共 252,498,380 字节。其中 0.6 的两份权重采用 INT8 存储，0.9 的编码器和生成解码器按 FP32 导出。另有少量词表和脚本。运行时、训练检查点、ASR 和对照模型单独计量。

## 训练来源

[Google mT5-small 权重](https://huggingface.co/google/mt5-small/tree/73fb5dbe4756edadc8fbe8c769b0a109493acf7a)和[上游实现](https://github.com/google-research/multilingual-t5)使用 Apache 2.0。新增代码采用 MIT，ASCEND 标注偏移采用 CC BY-SA 4.0。原底座使用 mC4，数据来源是公开网页，未逐项核查原始网页权利。上游语料说明及许可不等于对所有来源的权利保证。[FLEURS 简体中文](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)采用 CC BY 4.0。详见 NOTICE.txt 及随附许可。

0.9 从 0.8 的八层编码器和八层解码器继续训练。训练目标是 283 个输出符号和动态的修改位置，包含重复、犹豫、半句重说、改口、同音异义词，以及有意重复、两个对象分别赋值等反例。针对说一半重新开头、连续重复、犹豫音和语法上需要保留的相邻同字，第一阶段训练四轮。第二阶段再训练两轮，加入通过对齐的 FLEURS 语音识别稿，两个版本都参加开发集选型。优先比较关键字段、正常句的保留情况和旧版正确项的退步数量，其次比较整句命中和编辑距离，相同分数时选含语音样本的版本。训练与选择过程见 training.json。个人留样、测试用例和说吧输出均未用于本轮训练。音频时间用于辅助语言判断，语音识别器权重保持原样。

## 跨段复听

遇到两次转写开头只有部分相同的情况，先将同一处音频拼接复听，再用短时倒谱特征做动态时间规整，比较前一段和后一段的开头。额外检查不使用新的神经网络。高相似度不保证说话人相同。音量偏小、连续说话、方言或主讲人和背景音重叠时，仍可能漏掉重说。

在应用里持有原始音频时，可将 `bridge9.mjs` 的 `recheck` 函数接在现有本地识别器后。第三个参数接收 Float32Array，返回转写字符串或对应的 Promise。回传的 `reviews` 与同一份 PCM 和未改动的分段一起传给 `editor.analyze`。旧识别稿或旧波形的复听记录会因摘要不符而失效。

```js
import {recheck} from './bridge9.mjs';
const reviews = await recheck(segments, pcm, x => recognizer.decode(x), {
  limit: 5, budgetMs: 6500
});
```

每个候选接缝最多取前 5.3 秒和后 6.2 秒，间隔压缩到最多 150 毫秒。常规最多复听 5 处，超时或失败时停止发起新请求。已启动的底层识别可能继续运行，迟到的结果不会写回。`listened` 记录参与判断的接缝，`rejoined` 为原判断接受的接缝数，后续可能仍被拦截。`acousticChecks` 统计增加的频谱对齐检查，`confirmedRestart` 统计经两次发音及联合复听证实的重说，`keptTurns` 记录禁止后续文字去重跨越的接话边界，`extraJoins` 统计新增合并，`joined` 统计实际应用的合并。只允许删掉已有的重说残片，复听文本不会替换整段。数字、否定和敏感操作受保护。中断在指示词、介词等未完片段时，若复听逐字印证了重复开头和后续内容，允许合并完全相同的否定短语，保留后一次完整否定。对于包含“一”的常见量词短语也会检查重复，涉及数值的内容仍需核对。没有新证据时保留普通整理路径。离线跑分给复听更长预算，用于测量效果上限。

可在 MORAI 仓库根目录对本机的分段 JSON 数组与单声道裸 PCM 文件做端到端测试。此入口使用已安装的 Qwen3-ASR，不需要说吧。`$parts` 和 `$raw` 是本地文件路径。

```powershell
$homeDir='D:\MORAI-Models'
node tools/speech/polish/v9/listen9.mjs --model "$homeDir\morai-polish-09\model" --python "$homeDir\open-speech\runtime\python\python.exe" --packages "$homeDir\morai-polish\runtime" --segments $parts --pcm $raw
node --test tools/speech/polish/v9/bridge.test.mjs
```

## 复现

需要仓库中的语音和 TTS 依赖、ASCEND 普通话语料、已校验的 0.8 训练检查点、历史 text.json、voice.json 及模型、FLEURS、Qwen3-ASR 0.6B INT8 和支持 BF16 的 GPU。本机用 Python 3.11、PyTorch 2.7.1 + CUDA 12.6。训练源在 `tools/speech/polish/v9`。ZIP 的 `recipe` 是训练与测试源码快照，音频相关 Node 模块仍由项目仓库提供。请在仓库根目录用独立临时目录运行下列指令。请勿覆盖已有的版本目录。

```powershell
$w=Join-Path D:\Temp ("morai-rebuild09-"+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w
$env:TEMP=$env:TMP=$w
$env:PIP_CACHE_DIR="$w\pip"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:TORCH_HOME="$w\torch"
$src=Join-Path $pwd 'tools\speech\polish'
$env:PYTHONPATH="$src\v9;$src\v8;$src\v7;$src"
$prev='D:\MORAI-Models\morai-polish-08'
python -m pip install torch==2.7.1 --index-url https://download.pytorch.org/whl/cu126
python -m pip install -r "$src\requirements.txt" soundfile pyarrow==20.0.0
python -B -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
foreach ($part in 'dev','train') {
    python -B "$src\recordings.py" $w $part
    python -B "$src\interrupt6.py" $w $part
    node "$src\decode-field.mjs" "$w\break-$part" "--break-$part"
}
python -B "$src\v9\train9.py" $w $prev
python -B "$src\v9\train9.py" $w $prev --audio
python -B "$src\v8\natural8.py" $w
node "$src\v9\record9.mjs" $w natural
foreach ($stage in 'language','audio') {
    python -B "$src\v9\export9.py" $w $prev "$w\$stage" --stage $stage
    python -B "$src\v9\choose9.py" "$w\$stage" $prev $w "$w\choose-$stage.json"
    python -B "$src\v9\choose9.py" "$w\$stage" $prev $w "$w\stress-$stage.json" --stress
    python -B "$src\v9\verify.py" "$w\$stage" 2>&1 | Tee-Object "$w\verify-$stage.log"
}
python -B "$src\v9\freeze9.py" $w $prev "$w\release"
python -B "$src\v9\preview.py" "$w\release"
python -B "$src\v9\package.py" "$w\release"
$model="$w\release\model"
```

个人留样独立于训练。`v9/replay9.mjs` 仅在授权样本及指纹匹配时运行，使用 `--reference -` 从标准输入接收参考稿，参数还需提供 `--expect`、`--python`、`--packages`、`--previous`（0.8 模型目录）、`--model`、`--bin`、`--sayit` 与 `--report`。留样位于原客户端临时目录，回放时需使用该目录。个人报告只保留汇总。

## 公共横向对照

跨段部分使用两种来源。`cross` 与 `reserve` 从不同的 FLEURS 录音中各取 40 条。每组 24 条经变速、降幅、拼接模拟未完重说，16 条只切段。`takes` 与 `replica` 分别对 32 和 40 组前后句独立合成。`cross` 与 `takes` 初测后调整过跨段逻辑，发布版本以 `reserve` 和 `replica` 作为补测。个人留样和 ASCEND 都没有合成这些中断，实录的两次发音可能差异更大。

需另备解压的说吧 2.2.1、SayIt-Polish v2.2 4B Q4_K_M 及 Kokoro。包内没有对照模型和二进制程序。固定同一份识别稿，4B 使用听写模式，推理时不提供参考答案。权重和工作进程散列由 `compare.py` 校验。以下命令延续上面的复现环境。所有评测完成后清理自己创建的临时目录。

```powershell
$bin='D:\Temp\sayit'
$say='D:\MORAI-Models\sayit'
python -B "$src\field.py" "$w\field"
python -B "$src\field.py" "$w\field" --remaining
python -B "$src\v9\talk.py" $w
foreach ($kind in 'talk','cross','voice','takes','reserve','replica') {
    node "$src\v9\record9.mjs" $w $kind
}
foreach ($name in 'text','voice','manual','natural','cross','takes','reserve','replica') {
    python -B "$src\v9\bench9.py" $w $prev $model $bin $say $w $name --collect
    python -B "$src\v9\bench9.py" $w $prev $model $bin $say "$w\release" $name
}
python -B "$src\v9\ablate9.py" $w $prev "$w\release"
```

`ablate9.py` 使用相同的时标、初稿、复听和 0.9 处理逻辑，仅切换 0.8 与 0.9 的生成模型权重。程序核验快速整理模型、词表及输入指纹，逐组重新计算成绩，结果保存在 `ablation.json`。

固定的检验文件记录了本机 0.8 训练检查点和 0.6 快速通道权重指纹。更换 CUDA、运行库、ASR 或合成器可能影响训练及评测的可复现性。

[ASCEND 普通话对话](https://huggingface.co/datasets/CAiRE/ASCEND)只用于评测。0.8 的 64 条旧样本用于开发检查。0.9 从验证集和测试集选出 64 条，人工标记应移除的重复片段和犹豫音，其他字沿用语料转写。标注只覆盖指定口误，未覆盖口语润色的全部可接受答案。源代码中只保存行号和字符偏移。公开录音及完整转写不随包分发。
