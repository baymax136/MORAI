# MORAI-Polish 0.6

0.6 从 0.5 继续微调，集中处理半句重说、犹豫后重新起头、口头更正和跨句同音纠错。正式候选同时使用两个 MORAI 权重，重新判断冲突的词组和删除范围。请重点检查复杂改口和涉及不同对象的重复句。

中文听写稿的本地纠错、去重和分段。输入是一段已经识别完的文字，输出供人核对的建议稿。模型在 CPU 上运行，无须账号、显卡或联网推理。对人名、数字、否定、条件、时间、操作和金额请再看一遍。

## 本机试用和回退

- 此次试用目录为 `D:\MORAI-Models\morai-polish-06`。双击 `MORAI-Polish.exe`，点“试用示例”或粘贴自己的听写稿，再按 Ctrl + Enter。左边保留原文，右边给出建议。只有点击“复制结果”才写入剪贴板。清空或关闭后工具不保留历史。4000 字以内显示改动位置。
- 点“查看改动”会定位到第一处。点“下一处”逐个检查，点“还原此处”撤销当前差异。一次选中的是连续差异片段，复杂改口可能包含多个片段。修改左侧输入会清空旧结果，再次整理会从左侧重新开始。超过 4000 字只提供整篇对照。
- 窗口复用同级 `open-speech\runtime\python` 的 Python 和 `morai-polish\runtime` 的推理依赖。也可以从命令行运行本机的 `MORAI-Polish.cmd`。不要单独移动 exe 或 cmd。
- 退出窗口即可停止使用。旧版在 `D:\MORAI-Models\morai-polish-05\MORAI-Polish.exe`。原有客户端、语音模型、配对和留样设置均未替换。
- ZIP 提供模型、运行和微调源码、散列、许可及说明。无私有转写、原始录音、Python 运行时、ASR、说吧软件或外部整理权重。ZIP 中的文字入口可以独立运行。

## 解压包

在解压目录使用 Python 3.11。另配虚拟环境时只需安装 CPU 推理依赖。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'新版本发布之前，请先看看那台服务器的运行日记。' | python -B -X utf8 polish.py
python -B -X utf8 local.py
python -B -X utf8 qa.py
```

长驻进程可用 `python -B -X utf8 polish.py --jsonl --threads 4`。每行输入一个 UTF-8 JSON 字符串，每行返回一个 JSON 字符串。应用应保留原稿，超时或进程异常时使用原稿。源码目录运行时给 polish.py 添加 `--model` 和模型目录，给 qa.py 传入模型目录作为第一个位置参数。Windows 试用窗口和 local.py 检测到 16 个及以上逻辑处理器时启用 6 线程，其他环境及 Editor 接口默认 4 线程。

可在装有 .NET Framework 4.8 的 Windows 上重建试用窗口。把含推理依赖的 Python 放入 `runtime\python\python.exe` 或使用上面已有的同级环境。解压包中的 Preview.cs 仅用于编译，模型文件位于解压根目录或其 model 子目录。

```powershell
& "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /optimize+ /target:winexe /codepage:65001 /reference:System.Windows.Forms.dll /reference:System.Web.Extensions.dll /reference:System.Drawing.dll /out:MORAI-Polish.exe Preview.cs
```

## 实现和边界

- 基于 [Google mT5-small](https://huggingface.co/google/mt5-small/tree/73fb5dbe4756edadc8fbe8c769b0a109493acf7a)。保留八层编码器和 9,810 个输入符号，冻结词向量，增加标点嵌入与并行编辑分类。新模型从 248 个动作扩展到 261 个，共 24,424,624 个参数，其中 19,401,904 个参与微调。
- 训练强调相同词在不同上下文里的正反例、同音和近音、犹豫重说、主动改口以及应当保留的原文。新模型和原有 0.5 同时预测词组、删除动作和标点。已有的拼写证据与新模型给出的上下文判断按词组结合。连续的重复区间按右侧完整句对齐，丢弃相互重叠的删除建议。默认策略拒绝无凭据的插入，要求替换得到词形、模型和局部语境支持，对多字替换检查每个位置。删除须符合重复或改口条件，最后复核数字、标识符、否定和重要操作。
- 结尾只对部分完整日期、百分数及带单位的中文数词尝试换写，先反向验证读数。保护账号、端口、版本和金额等上下文。遇到“一百二”之类的省略说法会保留原文。直接使用 Python 接口时可以设 `editor.format_quantities = False` 关闭换写。
- 保留显式换行和标点，尝试补标点。每块输出最多 128 个单元，前后各参考至多 32 个单元，一次最多计算四块。无换行的长文在现有句末按长度、话题、问答关系选择段落边界。无法确定断句时会少分段。含路径、网址、列表、代码或引号等内容可能整段保留。
- 主要矩阵按通道以 INT8 存储，使用浮点计算。新权重 morai-polish.onnx 占 25,089,042 字节，辅助权重 morai-anchor.onnx 占 25,083,933 字节，合计 50,172,975 字节，运行内存另计。微调权重单独留在本机，日常使用无须加载。处理已完成的文本时不会参考音频，无法区分说话人、可靠补回漏音或判定歧义数字。避免对同一文本反复自动整理。
- [原始代码和预训练说明](https://github.com/google-research/multilingual-t5)及 [mC4 说明](https://huggingface.co/datasets/allenai/c4)可公开查阅。底座和派生权重按 Apache-2.0 提供，本历史版本（0.6）新增的代码按 MIT 提供。使用 [FLEURS 简体中文](https://huggingface.co/datasets/google/fleurs/tree/70bb2e84b976b7e960aa89f1c648e09c59f894dd)的公开训练录音和去重文字，以及自编生成器，FLEURS 采用 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)。详见 NOTICE.txt。上游网页原始内容的权利可能各异，未逐一审核。个人录音、整篇朗读稿、验收题和说吧输出均未用于梯度更新。

## 训练和导出 0.6

使用仓库的 `tools/speech/polish` 目录。复现需要 0.5 的训练检查点、词表、训练记录、ONNX 文件，支持 CUDA BF16 的 GPU，以及仓库所需 Node 依赖与 Qwen3-ASR 0.6B INT8。本机使用 PyTorch 2.7.1 + CUDA 12.6。模型 ZIP 提供运行代码和训练配方，完整音频模块和验收工具由仓库提供。

```powershell
$w = 'D:\Temp\morai-rebuild06'
New-Item -ItemType Directory -Path $w -ErrorAction Stop
$env:TEMP = $env:TMP = $w
$env:PIP_CACHE_DIR = "$w\pip"
$env:CUDA_CACHE_PATH = "$w\cuda"
$env:TORCH_HOME = "$w\torch"
$parent = 'D:\MORAI-Models\morai-polish-05'
$homeDir = Split-Path -Parent $parent
python -m pip install torch==2.7.1 --index-url https://download.pytorch.org/whl/cu126
python -m pip install -r requirements.txt soundfile
python -B -c "from pathlib import Path; from train import fetch; fetch(Path(r'$w\mt5'),True,True)"
foreach ($part in 'dev','train') {
    python -B recordings.py $w $part
    python -B interrupt6.py $w $part
    node decode-field.mjs "$w\break-$part" "--break-$part"
}
python -B adapt6.py $w $parent
python -B adapt6.py $w $parent --audio
foreach ($p in 35,65,100) {
    python -B export.py "$w\mt5" "$w\speech-$p" "$w\model-s$p"
}
python -B combine6.py "$w\model-s100" "$parent\model" "$w\model-route"
python -B combine6.py "$w\model-s100" "$parent\model" "$w\model-duo" --blend
$model = "$w\model-route"
python -B qa.py $model
python -B package_model.py $model "$w\MORAI-Polish-0.6-int8.zip"
```

前四轮使用生成的片段重说、同音词正反例及旧任务复习数据，种子 805331，去重后 78,143 条训练样本。随后两轮使用 27,312 条训练样本，种子 807731，包含局部对齐成功的 65 条真人原声拼接转写及其变体。开发集固定为 4,159 条，含 9 条类似语音转写。按开发指标选第 4 和第 2 轮。跨阶段有重放，条目数不能相加为独立样本量。不同 GPU、运行库和解码版本会影响复现结果。

拼接方法由 interrupt6.py 固定。取公开 FLEURS 训练集的 160 条和开发集的 24 条录音，在句首或句中重复一小段波形，改变速度、幅度并插入短暂停顿。通过真实 ASR 转写后，仅使用能与原文和后一次发音对齐的重复片段监督删除。模拟口误不能替代自然会话录音。个人留样不进入训练。

单模型候选分别保留 35%、65% 或 100% 第二阶段公共参数，新增输出行始终使用第二阶段的完整结果。对照组还比较了双模型混合和双模型按词组分配证据两种方法。最终使用 100% 检查点及 0.5 辅助图。模型显式绑定对应的旧词表与权重散列，不能替换成任意模型。

## 验证与对照

选型使用历史测试、旧词表诊断和本次开发集。需要本地 0.3 至 0.5 的历史结果目录。对照使用本地 [说吧 v2.2.1](https://github.com/henjicc/say-it/releases/tag/v2.2.1) 解包目录、[SayIt-Polish v2.2 4B Q4_K_M](https://modelscope.cn/models/henjicc/SayIt-Polish-v2.2) 和 Kokoro 中文语音。测试时各整理器使用同一份识别稿。验收过程中生成的中间语音和识别稿仅存放在临时工作区。

```powershell
$sayit = 'D:\MORAI-Models\sayit'
$bin = 'D:\Temp\sayit'
foreach ($name in 'baseline','s35','s65','s100','duo','route') {
    python -B select6.py $w $homeDir $name "$w\sel-$name.json"
}
node spoken.mjs "$w\voice6.json" --interruptions
python -B field.py "$w\field"
python -B field.py "$w\field" --remaining
node decode-field.mjs "$w\field"
node decode-field.mjs "$w\field\remaining" --remaining
python -B recordings.py $w test
node decode-field.mjs "$w\pcm-test" --test
python -B splice5.py --work $w --prepare
node decode-field.mjs "$w\splice" --splice
python -B interrupt6.py $w test
node decode-field.mjs "$w\break-test" --break-test
python -B bench6.py $w --bin $bin --sayit $sayit --collect text voice field alternate splice break
python -B bench6.py $w --model $model --baseline "$parent\model" --report "$w\benchmark.json"
node spoken.mjs "$w\extra6.json" --reserve
python -B overlap6.py $w $homeDir "$w\overlap.json"
python -B reserve6.py --work $w --model $model --baseline "$parent\model" --bin $bin --sayit $sayit --report "$w\reserve.json"
node review.mjs "$w\benchmark.json" "$w\review.html" --reserve "$w\reserve.json"
python -B stress.py --model $model --baseline "$parent\model" --report "$w\stress.json"
```

原有 FLEURS 测试集按每句话第一条录音计算，同文异声组另取其中 128 句的第二条录音。后两组模拟重说分别来自这 128 条的前半和后半，结果单独看。对照页只包含自编例句及合成语音的转写，公开真人朗读只展示统计。首轮 80 条的评测暴露出两类保护问题，修复后单独追加 40 条、各一种合成音色，未再调整权重或策略。个人回放需有本机授权留样和独立参考稿。replay.mjs 使用 `--expect` 确认留样指纹，并以 `--reference -` 从标准输入读取参考稿，默认只写汇总指标。
