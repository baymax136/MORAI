# MORAI-Polish 1.7 训练与横评复现

从仓库根目录打开 **PowerShell 7.3 或以上版本**，按顺序在同一个新会话执行。以下命令在 D 盘另建实验目录，保留已交付的 1.6 和 1.7。训练和横评需要 CUDA，普通的 CPU 试用无需完成这些步骤。

## 环境和本地文件

- 本次使用 Windows x64、RTX 4080 16 GB、Python 3.11.18、PyTorch 2.7.1+cu126、NumPy 1.26.4、ONNX Runtime 1.23.2、soundfile 0.14.0、sentencepiece 0.2.3、requests 2.34.2。下面复用本机的 Python 和基础库。另用 uv 安装本次所需的 ONNX、PyArrow、safetensors 到临时目录。使用其他环境时替换 `$py` 和 `$rt`，确认安装的是 CUDA 版 PyTorch。
- Node.js 26.13.0 和仓库锁文件对应的依赖须可用，包括 sherpa-onnx-node。Qwen3-ASR 0.6B INT8 使用 MORAI 已安装的 `asr-models\qwen3-asr-int8`。Windows 数据根目录取环境变量 `MORAI_DATA_DIR`，默认在 `%LOCALAPPDATA%\MORAI`。文件清单和校验值见 `lib/speech-refine.mjs`。
- `$old` 指向 1.6 完整交付目录，保留 `model`、`MORAI-Polish-1.6.safetensors`、分组指标、`faithful.json`、`blind.json` 和两份 `loss-*.json`。训练、导出和历史对照各自会校验所用文件。
- `$bin` 指向本机说吧 2.2.1 x64 的程序目录，须能找到 `sayit-llm.exe`、`target\release\transcribe.dll` 及其依赖。`$say` 放 `Qwen3-ASR-1.7B-Q5_K_M.gguf` 和 `SayIt-Polish-v2.2-4B-Q4_K_M.gguf`。下方示例用环境变量指定程序目录，也可直接填写本机已解压路径。`compare.py` 按 SHA-256 校验程序和两份模型。4B 只用于本地中文听写对照。

```powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$src = Join-Path $PWD 'tools\speech\polish'
$d = Join-Path $src 'v17'
$base = 'D:\MORAI-Models'
$old = "$base\morai-polish-16"
$py = "$base\open-speech\runtime\python\python.exe"
$rt = "$base\morai-polish\runtime"
$bin = $env:SAYIT_BIN
$say = "$base\sayit"
if (!$bin -or !(Test-Path -LiteralPath "$bin\sayit-llm.exe")) {
    throw '请先将 $bin 设为本机说吧 2.2.1 的程序目录'
}
$w = Join-Path 'D:\Temp' ('morai-repro17-' + [guid]::NewGuid().ToString('N'))
$o = Join-Path $w 'release'
New-Item -ItemType Directory -Path $o -Force | Out-Null
$env:TEMP = $env:TMP = $w
$env:UV_CACHE_DIR = "$w\uv"
$env:TORCH_HOME = "$w\torch"
$env:CUDA_CACHE_PATH = "$w\cuda"
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONIOENCODING = 'utf8'
$env:OPENBLAS_NUM_THREADS = '1'
uv pip install --python $py --target "$w\dependencies" --no-deps onnx==1.18.0 pyarrow==20.0.0 safetensors==0.6.2
$runner = "import sys,runpy;from pathlib import Path;p=Path(r'$src');sys.path[:0]=[str(p/('v'+str(i))) for i in range(17,6,-1)]+[str(p),r'$rt',r'$w\dependencies'];sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')"
function Invoke-PolishScript {
    & $py -B -X utf8 -u -c $runner @args
    if ($LASTEXITCODE) { throw "运行失败 $($args[0])" }
}
```

本机隔离式 Python 会忽略 PYTHONPATH，上面的函数显式加入仓库旧版本和依赖目录。每次调用单独启动解释器，避免 1.6 和 1.7 导入彼此的模块。保留 Python 断言。需要在线获取的数据限定为公开语料及安装依赖。

## 恢复原始录音，训练和导出

`corpus17.py` 获取固定版本的 [ASCEND](https://huggingface.co/datasets/CAiRE/ASCEND/tree/737e9800ae31be9932ba8464c80366559bd28424) 和 [FLEURS](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)，校验源文件后生成 16 kHz 单声道有符号 16 位小端 PCM。ASCEND 的参考稿去掉指定犹豫音，改编标注沿用 CC BY-SA 4.0。FLEURS 使用 CC BY 4.0 的原标注。训练仅使用公开训练文本和 `actual16` 中的 480 段训练录音初稿。

```powershell
Invoke-PolishScript "$d\corpus17.py" $w $old
node "$d\evidence17.mjs" $w --training actual16
Invoke-PolishScript "$d\train17.py" $w $old
Invoke-PolishScript "$d\freeze17.py" $w $old "$w\dev" --dev
Invoke-PolishScript "$d\dev17.py" $w $old "$w\dev"
Invoke-PolishScript "$d\train17.py" $w $old --asr
Invoke-PolishScript "$d\freeze17.py" $w $old $o
Invoke-PolishScript "$o\model\verify.py" "$o\model"
Invoke-PolishScript "$d\guard17.py" $o
Invoke-PolishScript "$d\test_bench17.py"
```

两阶段在 1.6 的固定编码器上训练 690,250 个参数，先用合成错字、漏字和干扰词训练 9 轮，再利用真实 ASR 对齐样本适配 4 轮。每批 256 条，种子分别为 171218 和 171219。按开发集评分选择检查点，本机第一阶段选中第 3 轮，第二阶段选中第 2 轮。开发评估也会生成 `pairs17-hashes.json`，务必在最终适配之前运行，以便评分读取最终的训练和开发记录。

`training.json` 记录每轮结果和检查点指纹。导出时将新旧恢复参数合并保存为 FP16。本机模型文件及权重布局合计 244,927,404 字节，导出上限为 245,416,096 字节。这个数字不含字典、Python、ASR、程序或显存。不同驱动和数值运算环境可能改变选中的轮次，不能用推理结果反选模型。

## 双 ASR、复听与同稿对照

六组旧录音共 416 段。新增普通话对话 144 段、朗读 64 段，另列中英混说 48 段。主表 `all` 为 624 段，`mixed17` 单列。ASCEND 的 7 位评测说话人与训练者分开，新旧评测包含相同说话人的不同句子。朗读排除 1.4 到 1.6 已取用的句子以及早期 0.4 用过的第一条录音，部分句子在更早评测中有过其他读法。

```powershell
$panels = 'session15','read15','session16','read16','reserve16','final16','session17','read17','mixed17'
node "$d\evidence17.mjs" $w --drafts @panels
Invoke-PolishScript "$d\drafts17.py" $w $old $bin $say @panels
node "$d\evidence17.mjs" $w @panels
$roots = [ordered]@{'1.6'=$old; '1.7'=$o; '4B'=$bin}
$env:OMP_NUM_THREADS = '2'
foreach ($v in $roots.Keys) {
    Invoke-PolishScript "$d\bench17.py" $w $v $roots[$v] challenge17 challenge16 @panels --sayit $say
}
Invoke-PolishScript "$d\score17.py" $w $old $o
Invoke-PolishScript "$d\diagnose17.py" $w $o
Invoke-PolishScript "$d\dropout17.py" $w $o
```

- `--drafts` 调用 0.6B，`drafts17.py` 调用 1.7B，核对每段 PCM 和顺序后保存两份初稿。无开关的 `evidence17.mjs` 使用同一 0.6B 变速两次复听，两次结果可能同错。中断实验只破坏首次识别的输入，完整原录音仍可用于复听。
- 三方分别处理完全相同的小模型初稿、大模型初稿和共识初稿。`loss` 为中断后的初稿。`loss-shared` 在复听一致时采用共同候选，否则保留受损初稿。`+audio` 和 `+marked` 是 MORAI 额外使用录音或中断标记的实验，4B 未接收音频证据。`dropout17.py` 另测已知中断时的可选恢复策略。
- 检查 `scores17.json` 的 `recordings` 是否为 672，以及 `inputs` 中的重合计数、`sameDrafts`、`legacyLossMatch` 和 `legacyMetricsMatch`。字符错误率忽略标点、空格及大小写。连续漏字按参考稿与初稿的编辑对齐定位，至少两个连续字符完整复原才计一次。意译可能增加字符错误率。
- `natural17.json` 对自然漏字分别核对另一个 ASR 初稿及两次复听。anyOfThree 表示三份候选中至少一份在原位置完整包含参考片段。此项只作事后诊断，编辑器看不到参考答案。

## 串行计时、语义检查和可选规则

待其他 GPU 工作结束后再计时。下面的规则对照文件放在交付根目录，保持主测的 `model` 目录不变。`revision17_first.py` 和 `revision17_second.py` 保留当时的规则快照，使用仓库原始字节，避免换行转换导致指纹不同。

```powershell
foreach ($v in $roots.Keys) {
    Invoke-PolishScript "$d\latency17.py" $w $v $roots[$v] --sayit $say
}
Invoke-PolishScript "$d\latency17.py" $w report $o
Copy-Item -LiteralPath "$d\revision17_first.py","$d\revision17_second.py","$d\revision17.py","$d\recapture17.py" -Destination $o
foreach ($v in $roots.Keys) {
    Invoke-PolishScript "$d\intent17.py" $w $v $roots[$v] --sayit $say
    Invoke-PolishScript "$d\revisionbench17.py" $w $v $roots[$v] --sayit $say
    Invoke-PolishScript "$d\revisionbench17.py" $w $v $roots[$v] --sayit $say --confirm
}
Invoke-PolishScript "$d\intent17.py" $w report $o
Invoke-PolishScript "$d\revisionbench17.py" $w first $o
Invoke-PolishScript "$d\revisionbench17.py" $w enhanced $o
Invoke-PolishScript "$d\check17.py" $o
Invoke-PolishScript "$d\review17.py" $o
```

`latency17.json` 记录预热后 192 条文字的单句速度和重复运行差异。语义题按预先指定的规则检查关键事实是否保留、已撤回的内容是否删除。`check17.py` 复验 60 条语义题、48 条改口与保留对照题和 48 条确认题。最终规则是在看到前述结果后调整的，`final-revision.json` 属于回归检查，独立确认结果仍看 `revisions17.json`。`review.html` 是离线对比页。

在安装了 MORAI Lite 测试文件的机器上，还可以从仓库根目录重跑语音相关的 Node.js 回归测试。

```powershell
$env:MORAI_LITE_TEST_FILES = "$base\morai-lite\files"
$tests = Get-ChildItem -Path test -File |
    Where-Object { $_.Name -match '^(speech-.+|phone-review)\.test\.mjs$' } |
    ForEach-Object FullName
node --test --test-concurrency=3 @tests "$src\v13\acoustics13.test.mjs" "$src\v14\acoustics14.test.mjs"
```

## 追加断流策略的独立复验

主测结束后固定 recapture17.py，从剩余可用的对话短句中按固定种子再选 96 条。每组沿用 session17 的处理脚本和中断规则。选择前先运行上面的 dropout17.py 和复制步骤。四个目录均位于单独的 holdout 路径下，不会替换主测数据。

```powershell
Invoke-PolishScript "$d\holdout17.py" $w $o select
foreach ($i in 0..3) {
    node "$d\evidence17.mjs" "$w\holdout\$i" session17
}
Invoke-PolishScript "$d\holdout17.py" $w $o score $old $bin $say
```

核对 holdout17.json 的 lock.samples 与 `184087aa3f38431b105ba41635d8ba91126223d11c6ac72b2a3b7a6e6db6430c`。这 96 条只测断流，未纳入双 ASR 主测。复验中说吧 4B 只获得受损初稿，+audio、+marked 及 additional 另用原始 PCM。

## 打包与清理

```powershell
Invoke-PolishScript "$d\package17.py" $o
Get-FileHash -Algorithm SHA256 "$o\MORAI-Polish-1.7.zip"
```

本机 Windows 试用窗口另用 `build17.ps1 -OutputDir <交付根目录>` 构建，需要 .NET Framework 4 的 64 位 C# 编译器。试用目录须与 `open-speech` 和 `morai-polish` 并列，或自备 `runtime\python\python.exe` 和 `runtime` 依赖。录音导入依赖仓库和本机 Node.js 的路径，移动后重新生成 `audio-local.json`。窗口不会自动替换客户端。

完成独立断流复验且 Windows 试用环境就绪后，可运行 `Invoke-PolishScript "$d\test_preview17.py" $w $o`，检查真实 WAV 的中间断流、结尾截断、选错录音、开关互斥和错误恢复。此检查从已知成功案例中选取两句，只用于功能回归。

复验完将需要保留的交付文件复制到新的目标目录。临时目录中含完整语料、训练中间权重、初稿和评测明细，不随模型分发。核实路径为本次生成的 `D:\Temp\morai-repro17-<随机编号>` 后清理整个实验目录。
