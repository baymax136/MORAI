# MORAI-Polish 1.8 训练与评测复现

以下命令从 MORAI 仓库根目录运行，使用同一个 PowerShell 7.3 或以上版本会话。按章节顺序执行，每次调用 Python 都会启动独立进程。实验缓存放在 D 盘临时目录，新发布目录与共享运行时并列，保留原有发布版。仅使用成品时请看 README。

## 本机环境

- 本次使用 Windows x64、GeForce RTX 4080 16 GB、CPython 3.11.18、PyTorch 2.7.1+cu126、NumPy 1.26.4、ONNX Runtime 1.23.2、soundfile 0.14.0、sentencepiece 0.2.3、requests 2.34.2、protobuf 5.29.5 和 uv 0.13.10。训练和 MORAI 推理用 CUDA，Qwen3-ASR 1.7B 用 Vulkan。复听的独立进程用 Python 的 `-I` 模式，解释器本身需要能导入 NumPy。
- 复用 `tools\speech\polish` 下 v7 至 v17、v17text、v18 的脚本和题库，以及 `tools\speech\lite` 中的下载脚本和清单。保留源码、旧模型和题库的原始字节与换行。恢复旧实验还需完整仓库的 `lib`、Node.js 26.13.0 和锁文件对应的依赖，包括 sherpa-onnx-node 2.0.3。
- 准备 1.6 原版、1.7 原版和 1.7 纯文字增强版三个完整交付目录。1.6 提供历史录音指纹，1.7 原版提供留出清单、复听策略和旧评测记录。1.7 纯文字增强版是本次训练起点及文字横评基线，需保留 `model`、`MORAI-Polish-1.7-text.safetensors`、根目录推理脚本，以及 `scores-text.json`、`replay-text.json`、`final-revision.json`、`confirm-text.json`、`echo-text.json` 等报告。
- 将 `SAYIT_BIN` 环境变量指向本机说吧 2.2.1 x64 程序目录或其完整解压目录。其下应有 `sayit-llm.exe` 和 `target\release\transcribe.dll` 及完整配套 DLL。实验使用的安装包 SHA-256 为 `dcc15eb55ddf3ae0da67421e737f2e0fe87182b62312191736b01c6a7b8dbe06`。`compare.py` 校验程序和权重，`audio18.py` 还会检查 DLL 名单及各自摘要。只有 `target` 目录的复听安装缺少 4B 程序，不能单独完成横评。
- `$say` 下预置 `Qwen3-ASR-1.7B-Q5_K_M.gguf` 和 `SayIt-Polish-v2.2-4B-Q4_K_M.gguf`。另在 MORAI 数据目录 `asr-models\qwen3-asr-int8` 中准备 Qwen3-ASR 0.6B INT8，仅用于复核旧断流组。Windows 上的数据目录来自 `MORAI_DATA_DIR`，默认为 `%LOCALAPPDATA%\MORAI`。模型清单见 `lib/speech-refine.mjs`。
- 依赖安装和公开语料下载需要联网。转写、复听、说吧中文听写对照和 MORAI 推理均在本机完成。若从源码包恢复，按仓库相对路径放置 `polish` 和 `lite`。外部模型、比较程序和历史交付目录需要另备。

~~~powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$src = Join-Path $PWD 'tools\speech\polish'
$d = "$src\v18"
$t = "$src\v17text"
$models = 'D:\MORAI-Models'
$old16 = "$models\morai-polish-16"
$old = "$models\morai-polish-17"
$base = "$models\morai-polish-17-text"
$py = "$models\open-speech\runtime\python\python.exe"
$rt = "$models\morai-polish\runtime"
$say = "$models\sayit"
$bin = $env:SAYIT_BIN
if (!$bin -or !(Test-Path -LiteralPath "$bin\sayit-llm.exe") -or
    !(Test-Path -LiteralPath "$bin\target\release\transcribe.dll")) {
    throw '请将 SAYIT_BIN 设为本机说吧 2.2.1 的完整目录'
}
$w = Join-Path 'D:\Temp' ('morai-repro18-' + [guid]::NewGuid().ToString('N'))
$o = Join-Path $models ('morai-polish-18-rebuilt-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w | Out-Null
New-Item -ItemType Directory -Path $o -Force | Out-Null
$env:TEMP = $env:TMP = $w
$env:UV_CACHE_DIR = "$w\uv"
$env:TORCH_HOME = "$w\torch"
$env:CUDA_CACHE_PATH = "$w\cuda"
$env:OPENBLAS_NUM_THREADS = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONIOENCODING = 'utf8'
uv pip install --python $py --target "$w\dependencies" --no-deps onnx==1.18.0 pyarrow==20.0.0 safetensors==0.6.2
$runner = "import sys,runpy;from pathlib import Path;p=Path(r'$src');sys.path[:0]=[str(p/'v18'),str(p/'v17text')]+[str(p/('v'+str(i))) for i in range(17,6,-1)]+[str(p),r'$rt',r'$w\dependencies'];sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')"
$run = @('-B','-X','utf8','-u','-c',$runner)
& $py -I -B -c "import numpy;print(numpy.__version__)"
~~~

这里显式传入模块路径，兼容忽略 `PYTHONPATH` 的嵌入式解释器。保留断言，不加 `-O`。所有 4B 任务按以下顺序串行执行。

## 还原语料、训练与导出

~~~powershell
& $py @run "$t\corpus_text.py" $w $old16 $old prepare
& $py @run "$d\corpus18.py" $w $o $old $base $bin $say prepare
& $py @run "$d\train18.py" $w $base
& $py @run "$d\export18.py" $w $base $o
Copy-Item -LiteralPath "$d\final18.py","$d\delivery18.py" -Destination $o
~~~

第一步按固定修订和摘要恢复 ASCEND、FLEURS、AISHELL-1 的历史 944 段录音，并单独还原 1.7 的 96 段留出录音。第二步按种子 181218 和 181219 加入 36 段 ASCEND 对话和 120 段 AISHELL-1 测试朗读，后者 20 位说话人各 6 段。36 段对话中有 30 段参考稿只有 6–7 字。新增录音按文本和 PCM 排重，允许使用先前出现过的测试说话人。原始录音转为单声道 16 kHz PCM16LE。来源和改编说明见 NOTICE.txt。

训练只取 `$w\speech-train.json` 和 `$w\mt5\train.tsv` 的训练文字。原句归一化后按哈希划分训练和开发集，再生成缺字、拼接、改口和同音替换的正反例。`registry18.json` 保存归一化样本哈希。训练种子 181226，原有 192 个单元中保留 152 个拟合边界分类，其余 40 个用于候选判断。检查初始状态和 12 轮更新，按开发集平均损失选取检查点。本次选择第 9 轮。

导出核对父检查点和原模型文件，保留 FP16 恢复头的形状及 1,626,126 个参数。`model\generator.json` 的 `sizes` 所列文件总计 244,927,404 字节。该口径不含外部识别器、运行时、单独的训练检查点或评测文件。GPU 软件环境变化可能造成训练数值不同，变更权重或推理脚本后需在新工作目录重新评测。

## 真人录音及同稿对照

~~~powershell
& $py @run "$d\corpus18.py" $w $o $old $base $bin $say drafts
& $py @run "$d\corpus18.py" $w $o $old $base $bin $say control
& $py @run "$d\corpus18.py" $w $o $old $base $bin $say audit
& $py @run "$d\voice18.py" old $w $base
& $py @run "$d\voice18.py" new $w $o $bin $say
& $py @run "$d\voice18.py" score $w $base $o
~~~

`drafts` 对 15 组共 1100 段原声逐条调用 Qwen3-ASR 1.7B。`control` 将同一初稿送入本机说吧 4B，目标语言为中文，不传参考稿、热词或上下文。`audit` 复核录音、参考稿、初稿、对照输出及训练集交集。1.7 发布的是两路 ASR 合并指纹，本次单独固定 1.7B 初稿指纹。出现差异时先核对模型、运行库、录音顺序和转写，保留原校验值。

`$w\drafts18.json` 是同稿输入，`$w\voice18.json` 逐条附有 4B 输出。两份文件都只供实验使用。`$o\corpus18.json` 记录摘要与指纹，`$o\voice18.json` 给出真人组的汇总结果。比较纯文字效果时使用 `1.7`、`text18` 和 `4B`。`1.8` 列另允许对触发条件的录音复听。按历史、新增、中文和中英混说分别查看，避免重复累计。

## 模拟断流和原声复听

~~~powershell
$audioArgs = @($w,$o,$old,$bin,$say)
& $py @run "$d\dropout18.py" small legacy @audioArgs
foreach ($split in 'legacy','fresh') {
    & $py @run "$d\dropout18.py" large $split @audioArgs
    & $py @run "$d\dropout18.py" control $split @audioArgs
    & $py @run "$d\dropout18.py" old $split @audioArgs
}
& $py @run "$d\dropout18.py" current legacy @audioArgs
& $py @run "$d\dropout18.py" report legacy @audioArgs
~~~

`small legacy` 用 Node 复核原 1.7 留出集的 0.6B 转写和历史证据。`large` 用 1.7B 在两个分组分别形成完整初稿和受损初稿。每组 96 段，`legacy` 是原 1.7 留出对话，`fresh` 是本轮 36 段新对话与按说话人轮取的 60 段新朗读。后者是主测的子集。`current legacy` 和 `report legacy` 在内部处理两个分组，各运行一次。

实验只在首轮识别用的副本中清零中间一段或提前截断末尾，复听时仍有完整 PCM。`auto` 自动决定是否复听，`full` 逐句强制复听，`marked` 仅告知中段或末尾中断。1.8 使用原速和两次轻微变速转写。4B 分别接收受损稿和完整稿。`$o\audio18.json` 中 `clear` 相关列使用完整稿，`clean` 单独以完整稿为基线。没有留存完整录音时不能据此推断恢复率。

## 文字盲测、历史回放与改口确认

~~~powershell
& $py @run "$d\test_written18.py"
& $py @run "$d\written18.py" $w verify $o
& $py @run "$d\written18.py" $w 1.7 $base
& $py @run "$d\written18.py" $w 4B $bin --sayit $say
& $py @run "$d\written18.py" $w 1.8 $o
& $py @run "$d\written18.py" $w report $o --base $base
& $py @run "$d\review18.py" $o
~~~

`blind18.json` 含 208 条独立编写的文字样本。新题和十组旧题分别统计。2–8 字缺口每种长度 4 条，共 28 条，均有段内重复术语及对应完好句。`bothExact` 要求受损句改对且完好句保留。该专项不能代表任意连续漏字的恢复能力。`written18.json` 记录初版策略的结果，`review.html` 供逐条检查。保真和主动改口分别计分，区分归一化命中、逐字匹配和关键事实保留。

~~~powershell
& $py @run "$d\confirm18.py" $w 1.7 $base
& $py @run "$d\confirm18.py" $w 4B $bin --sayit $say
& $py @run "$d\confirm18.py" $w 1.8 $o
& $py @run "$d\confirm18.py" $w final $o
& $py @run "$d\confirm18.py" $w report $o --base $base
& $py @run "$d\recheck18.py" $w $o
~~~

`recheck18.py` 用最终改口策略回放已经见过的题。`confirm18.py` 对另一组改口和保留样本分别运行上版、4B、初版 1.8 和最终策略。回放、初次盲测和后续确认分开解读，保留初始记录。

## 回归、构建与归档

~~~powershell
& $py @run "$d\test_audio18.py"
$cpu = "import runpy,sys;sys.modules['torch']=None;sys.path[:0]=[r'$o',r'$o\model',r'$rt'];sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')"
& $py -B -X utf8 -c $cpu "$o\model\verify.py" "$o\model"
~~~

如需同时复核本次仓库级语音回归，准备 MORAI Lite 的本机测试模型，再从仓库根目录运行以下命令。

~~~powershell
$env:MORAI_LITE_TEST_FILES = "$models\morai-lite\files"
$tests = Get-ChildItem -Path test -File |
    Where-Object { $_.Name -match '^(speech-.+|phone-review)\.test\.mjs$' } |
    ForEach-Object { $_.FullName }
node --test --test-concurrency=3 @tests "$src\v13\acoustics13.test.mjs" "$src\v14\acoustics14.test.mjs"
~~~

在 Windows 构建试用程序，结束其他 GPU 负载后串行计时。保留工作目录中的文字预测缓存，`speed18.py` 会核对本次输出与先前结果。计时只覆盖预热后的 1.8 文字推理，使用原 328 条文字题。另检查 736 条字段保护用例，对其中的 700 个不同输入分别运行保真和改口模式。

~~~powershell
& "$d\build18.ps1" -HomeDir $o
& $py -B -X utf8 -c $cpu "$o\verify18.py"
& $py @run "$d\speed18.py" $w $o
& $py @run "$d\chain18.py" $w $o $bin $say
& $py @run "$d\manual18.py" $w $o $old $bin $say
& $py @run "$d\package18.py" $o
~~~

chain18.py 逐条打开 156 段新增 WAV。manual18.py 通过试用入口再跑中间和末尾断流的 192 对录音与初稿，评估匹配检查可能带来的退回。主动改口第一次封存用 revision18.py，第二次确认用 final18.py。额外保留保护逻辑在 delivery18.py，只能退回原稿。recheck18.json 和 replay.html 属于已见题回放，未重新定义盲测结果。

交付前核对产物及其摘要。只保留要交付的模型、程序、说明、汇总、人工题对照和归档。核对临时工作目录的完整路径后清理原始录音副本、真人逐条转写和实验缓存。
