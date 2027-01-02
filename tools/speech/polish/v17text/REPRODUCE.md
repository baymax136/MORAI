# 1.7 纯文字增强版复现

从 MORAI 仓库根目录打开 PowerShell 7.3+。源码压缩包中的 polish、lite 文件按 tools/speech 下相同的相对路径组织。完整复现还用到 MORAI 的 Node 依赖、ASR、本机说吧程序和两份历史发布目录，均未打入 ZIP。仅推理时按 README 操作即可。

## 环境

本机使用 RTX 4080、Windows x64、Python 3.11、PyTorch 2.7.1+cu126、NumPy 1.26.4、ONNX Runtime 1.23.2、soundfile 0.14.0、sentencepiece 0.2.3、requests 2.34.2 和 Node.js 26。安装仓库锁定的 sherpa-onnx-node 等依赖，准备应用中的 qwen3-asr-int8。说吧 2.2.1 程序目录包含 sayit-llm.exe、target/release/transcribe.dll 及其运行依赖。将环境变量 SAYIT_BIN 指向该目录。对照所需两份 GGUF 放在下方 $say 目录。保留 1.6 和 1.7 交付目录中的模型、检查点、汇总指标、文字题、1.7 留出集清单。输入文件、推理脚本和公告的模型指纹严格校验，保持原换行和编码。

~~~powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$src = Join-Path $PWD 'tools\speech\polish'
$d = "$src\v17text"
$s = "$src\v17"
$base = 'D:\MORAI-Models'
$old16 = "$base\morai-polish-16"
$old = "$base\morai-polish-17"
$py = "$base\open-speech\runtime\python\python.exe"
$rt = "$base\morai-polish\runtime"
$say = "$base\sayit"
$bin = $env:SAYIT_BIN
$w = Join-Path D:\Temp ('morai-text-' + [guid]::NewGuid().ToString('N'))
$o = Join-Path $w 'release'
New-Item -ItemType Directory -Path $o -Force | Out-Null
$env:TEMP = $env:TMP = $w
$env:UV_CACHE_DIR = "$w\uv"
$env:TORCH_HOME = "$w\torch"
$env:CUDA_CACHE_PATH = "$w\cuda"
$env:OPENBLAS_NUM_THREADS = '1'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:PYTHONIOENCODING = 'utf8'
uv pip install --python $py --target "$w\dependencies" --no-deps onnx==1.18.0 pyarrow==20.0.0 safetensors==0.6.2
$runner = "import sys,runpy;from pathlib import Path;p=Path(r'$src');sys.path[:0]=[str(p/'v17text')]+[str(p/('v'+str(i))) for i in range(17,6,-1)]+[str(p),r'$rt',r'$w\dependencies'];sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')"
function Invoke-PolishText {
    & $py -B -X utf8 -u -c $runner @args
    if ($LASTEXITCODE) {throw "运行失败 $($args[0])"}
}
~~~

## 训练与原始录音

按 1.7 固定版本恢复 FLEURS、ASCEND 历史录音。另从 AISHELL-1 测试集抽取未用录音。语料来源、文件摘要、去重和筛选顺序在 corpus_text.py、v17/corpus17.py、v17/holdout17.py 及 NOTICE.txt 中。所有原始音频、ASR、样本索引和临时缓存均放在工作目录。只用训练拆分的文字更新参数，开发集按原句划分。第一阶段训练接缝和长度，第二阶段训练全遮盖及部分遮盖的恢复残差。选择依据仅为各阶段开发指标。GPU 环境不同可能导致检查点数值变化。修改权重后只能重新出分。

~~~powershell
Invoke-PolishText "$d\corpus_text.py" $w $old16 $old prepare
Invoke-PolishText "$d\train_text.py" $w $old
Invoke-PolishText "$d\train_fill.py" $w $old
Invoke-PolishText "$d\export_text.py" $w $old $o
& "$d\build_text.ps1" -OutputDir $o
$audio = 'session15','read15','session16','read16','reserve16','final16','session17','read17','mixed17','session18','read18','mixed18','aishell18'
Invoke-PolishText "$d\corpus_text.py" $w $old16 $old small
Invoke-PolishText "$s\drafts17.py" $w $old16 $bin $say @audio
Invoke-PolishText "$d\corpus_text.py" $w $old16 $old audit
~~~

## 同稿对照

每次启动新进程，避免不同版本同名模块串用。1.7 是上版，text 是本轮初版，refined 是冻结的保真版。4B 仅作对照，使用说吧本地中文模式。首轮缓存每条同稿原样输入，保护集相同输入只跑一次。评分后按相同次序串行计时。已见题回放复用相同输入的推理结果，独立延迟测试禁用该缓存。

~~~powershell
$rootFor = @{'1.7'=$old; '4B'=$bin; text=$o; refined=$o; dialogue=$o; transfer=$o}
$written = 'challenge17','challenge16','intent17','corrections17','confirmation17','blind','guard'
foreach ($v in '1.7','text','4B') {
    Invoke-PolishText "$d\bench_text.py" $w $v $rootFor[$v] @audio @written --sayit $say
}
Invoke-PolishText "$d\bench_text_score.py" $w $old $o
foreach ($v in '1.7','text','4B') {
    Invoke-PolishText "$d\bench_text.py" $w $v $rootFor[$v] blind --speed --sayit $say
}
Invoke-PolishText "$d\bench_text_score.py" $w $old $o --latency
Invoke-PolishText "$d\stress_text.py" $w $old $o $bin $say
Invoke-PolishText "$d\replay_text.py" $w $old $o
Invoke-PolishText "$d\replay_text.py" $w $old $o --speed
foreach ($v in '1.7','4B','text','refined') {
    Invoke-PolishText "$d\bench_text_confirm.py" $w $v $rootFor[$v] --sayit $say
}
Invoke-PolishText "$d\bench_text_confirm.py" $w report $o
foreach ($v in '1.7','4B','refined') {
    Invoke-PolishText "$d\echo_text.py" $w $v $rootFor[$v] --sayit $say
}
Invoke-PolishText "$d\echo_text.py" $w report $o
~~~

## 分阶段改口验证

dialogue 和 transfer 分别对应两次策略冻结。最后在 release17.py 增加附着在谓语内的“不对”和尚未完成的改口检查。final_score.py 只重放用户主动开启的改口模式，逐项核对该检查只能撤销修改，保留所有原始盲测结果。默认保真、主动改口分别评分。打包前检查试用窗口、CPU 路径、完整性和档案成员。

~~~powershell
Invoke-PolishText "$d\dialogue_replay.py" $w $o
foreach ($v in '1.7','4B','refined','dialogue') {
    Invoke-PolishText "$d\dialogue_bench.py" $w $v $rootFor[$v] --sayit $say
}
Invoke-PolishText "$d\dialogue_bench.py" $w report $o
Invoke-PolishText "$d\transfer_bench.py" $w verify $old
foreach ($v in '1.7','4B','dialogue','transfer') {
    Invoke-PolishText "$d\transfer_bench.py" $w $v $rootFor[$v] --sayit $say
}
Invoke-PolishText "$d\transfer_bench.py" $w report $o
Invoke-PolishText "$d\final_score.py" $w $o
Invoke-PolishText "$d\review_text.py" $o
Invoke-PolishText "$d\release_view.py" $o $w
Invoke-PolishText "$d\bench_text_tests.py"
Invoke-PolishText "$d\test_spoken17.py"
Invoke-PolishText "$d\test_explicit_release.py"
Invoke-PolishText "$o\verify_release.py"
Invoke-PolishText "$o\model\verify.py" "$o\model"
Invoke-PolishText "$d\package_text.py" $o
~~~

归档中不保存音频、实际转写、商业模型、私有环境和比较程序。只将要保留的结果移出实验目录，核对工作目录完整路径后清理本次临时文件。
