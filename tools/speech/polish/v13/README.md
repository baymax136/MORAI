# MORAI-Polish 1.3

本机中文听写纠错。1.3 继续微调 1.2 的 mT5 派生模型，增加发音检索、基于原音的候选核验和带时间信息的跨段重说判断。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'今天上午，今天上午我在外地开会。' | python -B -X utf8 thirteenth.py
python -B -X utf8 verify.py
```

## 本机试用与接口

在本机版本目录中打开 `MORAI-Polish.exe`，粘贴识别稿后按 Ctrl + Enter。左边保留原话，右边可单独还原。试用窗口只处理文字。该程序复用已有的 MORAI Python 和 ONNX 运行环境。上文命令供解压到另一台机器后试用。

```python
from pathlib import Path
from thirteenth import Editor

editor = Editor(Path("."), threads=4)
editor.warm()
parts = [{"text":"老师刚", "start":0, "end":970},
         {"text":"老师刚进教室。", "start":1450, "end":3570}]
draft = " ".join(p["text"] for p in parts)
value, counts = editor.analyze(draft, segments=parts, terms=["声学模型"])
print(value, counts)
```

- 每条分段包含文字、开始和结束时间，单位为毫秒，使用同一录音的绝对时间轴。按原顺序用空格拼接。可选的 `pcm` 是单声道 16 kHz 16 位小端原始音频。可在 JSONL 模式传入 Base64 的 `pcm16`、`text`、`segments`、`reviews` 和 `terms`。无音频时可以直接调用 `editor.polish(text)`。
- 词表外指未配置固定的原词到目标词映射。候选来自字音、普通词频索引、当前稿件重复短语、最多 64 条三至五字上下文词及可选的本地 ASR 复听。索引内仍缺少方言、人名和新词。有合理本义的同音词通常保留，缺字和整句漏听也可能保留。多音字首读和变速转写都可能有偏差。
- 生成模型给出指针及词级概率。只有候选通过局部核验和关键字段检查才接受。真实接缝上判断前半句是否仍在后面出现，额外处理两次明确改口及平行句式。间隔、否定、金额、数字、说话对象变化等会限制删除。保留原文和人工撤销入口。不要将纠错结果直接用作自动执行操作的触发条件。
- 术语和原有跨段整理优先。新发音替换只落在内容仍完整、能唯一定位、没有与其他替换重叠的原始片段上。标点变化可以保留。无法定位则放弃。已保存旧评测和修订记录。该处理修复来自个人样本的回归，模型训练和检查点选择没有使用个人数据。
- 四个 ONNX 权重合计 252,498,380 字节。发音、词频和词形保护索引 `readings.gz` 另占 758,989 字节。原始模型、Python 依赖、ASR、对照模型、训练检查点均单独存放。

## 可选的音频复听

```js
import {recheck} from './bridge10.mjs';
import {alternatives} from './acoustics13.mjs';

const joint = await recheck(segments, pcm, decode);
const sound = await alternatives(segments, pcm, decode, {limit:3, budgetMs:3800});
const reviews = {...joint,...sound};
```

`pcm` 为 Node Buffer，`decode` 接收 Float32Array 并返回识别文字或 Promise。可以只执行其中一种复听。完成后将结果与未改动的分段、原稿和同一份 PCM 送入 `editor.analyze`。调用方需串行调度同一个原生解码器，取消只停止等候，不保证原生解码立刻退出。只处理可信的本地复听记录。时间和 PCM 摘要用于防止旧记录误用，不提供源身份验证。

新增通路复用已有 ASR，以 0.963 和 1.034 倍采样步长另做识别。仅考虑相邻文字能对齐、两次转写一致、汉字读音相同或相近且词语证据更强的短替换。会跳过时长不足 300 毫秒或超过 24 秒的片段。这些结果相互关联，不能当作独立的声学模型或音素后验。全段变速复听成本较高，适用于离线排查和不确定片段。单纯提供 PCM 不会自动启动 ASR。

`redecoded` 记录读取到的额外转写数，`audioProposals` 在双次一致性检查前统计。通过局部核验的来源记入 `fromAudio`、`fromReading` 和 `fromContext`。最终的片段覆盖见 `patchedSegments` 与 `conflictSkipped`。跨段复述、显式连续改口和异常回退分别见 `restarts`、`chains` 和 `proposalFallback`。每个建议仍可能受到下游保护。

在 MORAI 项目根目录用现有 0.6B 和分段文件复测的示例命令如下。

```powershell
$homeDir='D:\MORAI-Models'
node tools/speech/polish/v13/listen13.mjs --model "$homeDir\morai-polish-13\model" --python "$homeDir\open-speech\runtime\python\python.exe" --packages "$homeDir\morai-polish\runtime" --segments $parts --pcm $raw
```

## 来源和复现

生成器来自 1.2 的 mT5-small 派生检查点。保持原来的输出词表和层数，沿用前级快速模型。训练用 FLEURS 中文训练和开发文字、ASCEND 训练说话人的文本及部分实际识别稿和停顿信息，并合成对照句。字音从 pypinyin 0.55.0 编译，词频取自 jieba 0.42.1。保留低频词和专名的布隆过滤器只用于拦截修改。许可与修改记录见 `NOTICE.txt`、`jieba.LICENSE`、`pypinyin.LICENSE` 和随附许可文件。个人录音与说吧输出均未用于训练，模型包不携带这些数据。

复现依赖 MORAI 仓库及本机的 ASR、Kokoro、独立评测运行文件和前版检查点。ZIP 的 recipe 包含训练与评测代码快照，语音和 TTS 相关 Node 依赖由仓库提供。使用 PowerShell 7、Python 3.11、PyTorch 2.7.1+cu126、支持 BF16 的 GPU，进入仓库根目录。以下命令简写为 python，运行环境需已安装 `tools/speech/polish/requirements.txt` 中的依赖以及 soundfile、pyarrow 20.0.0。模型导出对比使用 ONNX Runtime 1.23.2。

```powershell
$src=Join-Path $pwd 'tools\speech\polish'
$w=Join-Path 'D:\Temp' ('morai-rebuild13-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w
$env:TEMP=$env:TMP=$w
$env:PIP_CACHE_DIR="$w\pip"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:TORCH_HOME="$w\torch"
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONPATH="$src\v13;$src\v12;$src\v11;$src\v10;$src\v9;$src\v8;$src\v7;$src;$w\deps"
$old='D:\MORAI-Models\morai-polish-12'
$o="$w\release"
New-Item -ItemType Directory -Path $o
python -m pip install --no-deps --target "$w\deps" pypinyin==0.55.0
python -m pip install --no-deps --target "$w\words" jieba==0.42.1
curl.exe -fsSL https://raw.githubusercontent.com/fxsjy/jieba/master/LICENSE -o "$w\jieba.LICENSE"
python -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
python "$src\v13\inventory13.py" $w
python "$src\v13\inventory13.py" $w --runtime
python "$src\v10\conversations.py" $w
python "$src\v9\talk.py" $w
foreach($i in 0,1,2){
  python "$src\v10\harvest.py" $w $i
  node "$src\v10\record10.mjs" $w "live$i"
}
python "$src\v11\labels11.py" $w
node "$src\v11\record11.mjs" $w focus11
python "$src\v12\session12.py" $w
node "$src\v12\record12.mjs" $w session12
python "$src\v13\train13.py" $w $old
python "$src\v13\train13.py" $w $old --context
foreach ($s in 'phonetic','context'){
  $f=if ($s -eq 'phonetic') {'candidate'} else {'adapted'}
  $choice=if ($s -eq 'phonetic') {'dev-choices'} else {'ctx-choices'}
  $stress=if ($s -eq 'phonetic') {'safety'} else {'ctx-safety'}
  python "$src\v13\export13.py" $w $old "$w\$f" --stage $s
  python "$src\v13\verify.py" "$w\$f"
  python "$src\v13\choose13.py" "$w\$f" $old $w "$w\$choice.json"
  python "$src\v13\choose13.py" "$w\$f" $old $w "$w\$stress.json" --stress
}
python "$src\v13\freeze13.py" $w $old $o
python "$src\v13\separation13.py" $w $o
python "$src\v13\preview.py" $o
python "$src\v13\package.py" $o
```

已保存的模型以 `training.json` 内的摘要为准。不同硬件、并行算子或依赖可能影响复训结果。首次择优后的仲裁调整保留在 `initial.json` 与 `training.json` 的 arbitration 项中。`postcheck13.py` 是历史版本升级记录，重新训练时直接使用最终版即可。

### 评测

另备本机说吧 2.2.1 的工作进程与 4B Q4_K_M 权重。compare.py 在运行前核对摘要。使用听写模式和中文语言字段，不给参考答案。横向测试以同一份初始识别文字为准，MORAI 音频通路另有分段、时间及复听信息。以下示例沿用上述变量。

```powershell
$bin="$w\sayit"
$say='D:\MORAI-Models\sayit'
python "$src\v13\session13.py" $w
foreach ($kind in 'session13','voice','pairs'){
  node "$src\v13\record13.mjs" $w $kind --extra
}
foreach ($kind in 'natural','manual','text','voice','pairs'){
  python "$src\v13\bench13.py" $w $old "$o\model" $bin $say $o $kind --collect
  python "$src\v13\bench13.py" $w $old "$o\model" $bin $say $o $kind
}
python "$src\v13\ablate13.py" $w $old $o
python "$src\v13\controlled13.py" $w $old $o
python "$src\v13\upstream13.py" $w $old $o $bin $say
python "$src\v13\ambiguity13.py" $w $old $o $bin $say
python "$src\v13\latency13.py" $o $old $bin $say
node --test "$src\v13\acoustics13.test.mjs"
```

同一组公开录音的逐字稿与识别稿、同一组自编题的直接文字与合成识别稿分别复用素材。`controlled13.py` 将人工错误放入有正确朗读的录音初稿，单独检验有声音佐证时的修复能力。不能和真实识别结果混算。个人回放由 `replay13.mjs` 调用，需恢复客户端正常的临时目录、核实录音摘要并从标准输入另传参考稿。只输出匿名统计。`review.mjs` 在模型目录之外生成本机评测页面，需先有这份个人汇总。
