# MORAI-Polish 1.6

中文听写纠错实验版。复用 1.5 的语音整理器、中文 BERT 和词音索引，增加 935,876 个可训练参数。上下文模型只保存一份。模型文件和权重布局合计 245,416,096 字节，原版为 249,850,996 字节。统计不含词表、脚本、运行时、ASR 和显存。第三方来源和改动记录见 NOTICE.txt。

## 本机试用

本机已配置的 MORAI-Polish.exe 可粘贴文字，按 Ctrl + Enter 处理，支持逐处还原。仅处理文字，不开麦。ZIP 是可单独运行的 Python 模型包，需先解压。建议 Python 3.11、NumPy 1.26.4 和 ONNX Runtime 1.23.2。使用 GPU 时还需要支持 CUDA 的 PyTorch，本次在 2.7.1+cu126 上验证。

```powershell
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
'从地站出来再往前走。' | python -B -X utf8 sixteenth.py --backend auto
python -B -X utf8 verify.py
```

```python
from pathlib import Path
from stream16 import Editor
editor = Editor(Path("."), threads=4, backend="auto")
editor.warm()
editor.semantic.load()
print(editor.semantic.provider.name)
print(editor.analyze("早晨我在图书馆里看书。"))
```

建议录音之前完成预加载并在进程内复用。auto 在没有 CUDA 或设备运行失败时切换 CPU。cpu 显式用 ONNX Runtime，cuda 要求 PyTorch CUDA 就绪。GPU 路径使用 FP16、缩放点积注意力，共享权重在显存中临时展开。CPU 仍负责编码准备、规则、旧的整理器、轻量分类和输出保护。后端对齐测试只覆盖报告中的样本，不能保证任意输入逐字一致。

## 可选的保真模式

如果更在意逐字一致，可在同一包里用 faithful16.py，或从 faithful16 导入 Editor。接口沿用 stream16.Editor。保留原有数字书写、没有音频佐证的重说和部分不确定同音修改。代价是保留更多口误。遇到保护冲突会保留整段原文。此模式在分析主测后新增，主结果和额外 48 段独立复验分别查看。桌面文字试用窗口默认整理口误。勾选右上角的“保真模式”后再次点击整理，窗口会复用已经预热的模型。示例命令为 python -B -X utf8 faithful16.py --backend auto。

## 录音复听接口

- sixteenth.py 提供文字纠错和普通复听。stream16.py 在此基础上处理双次复听与初稿的分歧，并支持已知漏帧。两者支持 --jsonl，按行输入 UTF-8 JSON。每条返回 text 和 stats，或返回错误。text 是初稿，terms 是可选的保护词列表。
- 传入 planOnly 为 true 和 segments 数组可以获取建议复听的位置。每段含 text、start、end，时间单位为毫秒。提供录音的请求还要带 pcm16，内容为 16 kHz 单声道有符号小端 16 位 PCM 的 Base64 编码，以及本机生成的 reviews.acoustic。每项含 i、id、heard，id 绑定 PCM 和范围，heard 是语速及静音前缀不同的两次离线识别。两次同源解码存在相关性。只接受受信任的本机复听结果，散列仅用于排除录音错配。
- 当上游明确知道初稿曾丢帧或提前结束，且仍保留完整的同段原始录音，可以在对应分段写入 truncated 为 true，loss 为 internal 或 tail。缺一项即不使用专门的断流重建。不能把这个标记当成一般的低置信度提示，也无法找回从未录下的声音。可用仓库中的 listen16.mjs 生成本地复听，依赖仓库的 Qwen3-ASR 配置。正式手机和桌面应用尚未接入这一新增标记。
- 文字补全最多 3 个字，仅限较短单句。校验漏字位置、长度、无提示掩码、恢复头、词边界。较长文本仍可分窗纠正错字。有完整音频和已知缺口时，复听允许单处净增至多 4 个字。金额、否定、代词、引用、保护词、冲突结果或已编辑区域会触发不同保护。请人工核对姓名、技术词和操作条件。
- 两次复听已一致仍可能同错，特别是同时说话或背景旁白。该组件没有新增说话人分离功能。程序不把原始录音写入发布包。

## 在仓库中复验

需完整 1.5 交付目录、仓库语音依赖、CUDA 版 PyTorch、ONNX 1.18、safetensors 0.6.2、pyarrow 20、soundfile 和 PowerShell 7。评测另需本地 Qwen3-ASR 0.6B INT8、1.7B Q5_K_M 和说吧 2.2.1 中文整理程序及其 4B Q4_K_M 权重。$bin 和 $say 由调用方指向对应的程序和模型目录。以下按标准 Python 环境列出步骤。使用隔离式 Python 时请把 PYTHONPATH 的各项显式插入 sys.path。全程使用新的临时目录，确认完成后清理。

```powershell
$src=Join-Path $pwd 'tools\speech\polish'
$d="$src\v16"
$old='D:\MORAI-Models\morai-polish-15'
$w=Join-Path D:\Temp ('rebuild16-'+[guid]::NewGuid().ToString('N'))
$o=Join-Path $w 'release'
New-Item -ItemType Directory -Path $o -Force
$env:TEMP=$env:TMP=$w
$env:TORCH_HOME="$w\torch"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:PYTHONDONTWRITEBYTECODE='1'
$env:OPENBLAS_NUM_THREADS='1'
$env:PYTHONPATH="$d;$src\v15;$src\v14;$src\v13;$src\v12;$src\v11;$src\v10;$src\v9;$src\v8;$src\v7;$src"
Copy-Item "$old\model\readings.gz" "$w\readings.gz"
python -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
python "$src\v10\conversations.py" $w
python "$src\v9\talk.py" $w
python "$src\v14\readings14.py" $w test
python "$src\v15\corpus15.py" $w
python "$src\v15\read15.py" $w
python "$d\read16.py" $w
python "$d\speech16.py" $w
python "$d\bundle16.py" "$w\candidate" $old
node "$d\decode16.mjs" $w actual16
python "$d\train16.py" $w
python "$d\train16.py" $w --aligned
python "$d\freeze16.py" $w $o
python "$d\reserve16.py" $w
foreach ($kind in 'session15','read15','session16','read16','reserve16'){
  node "$d\decode16.mjs" $w $kind
  python "$src\v15\controls15.py" $w $bin $say $kind
}
node "$d\audio16.mjs" $w session16 read16 reserve16
node "$d\audio16.mjs" $w session16 read16 --more
foreach ($kind in 'text','stress','confirm'){
  python "$d\controls16.py" $w $bin $say $kind
}
python "$d\benchmark16.py" $w $old $o text stress session16-small read16-small session15-small read15-small session16-large read16-large session15-large read15-large
python "$d\benchmark16.py" $w $old $o reserve16-small reserve16-large
python "$d\confirm16.py" $w $old $o
python "$d\latency16.py" $w $old $o $bin $say
python "$d\verify.py" "$o\model"
python "$d\guard16.py" "$o\model" "$o\guard.json"
python "$d\diagnose16.py" $w $o
python "$d\equiv16.py" $w $old $o
python "$d\faithbench16.py" $w $o
python "$d\final16.py" $w
node "$d\decode16.mjs" $w final16
python "$src\v15\controls15.py" $w $bin $say final16
python "$d\blind16.py" $w $old $o
python "$d\results16.py" $o
python "$d\preview.py" $o
python "$d\package.py" $o
```

训练在开发集比较定位与长度同时正确的次数、给定位置时复原正确的字数、正常句告警数，选择前两者之和减半数告警的最高分。无须提供个人录音。候选保护阈值用开发集设置，重新训练可能因浮点运算等因素而有小幅波动。报告中的个人历史文字通过 transcript16.mjs 从标准输入单独评分，未放入包内。replay16.mjs 可用于未过期、明确授权、指纹匹配的本机测试留样。未发生的个人音频复听不能用文字评分推断。
