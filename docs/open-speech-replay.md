# 开源语音复测

配对电脑可以通过 `tools/replay-speech-sample.mjs --open` 重跑旧版本留下且尚未过期的测试录音。当前安卓端和网页端不会创建新样本。此命令独立于实时听写，既不替换手机模型，也不改用户配置。默认只显示计时和评分。加入 `--text` 会在当前终端显示文字。原始 PCM 从已有的加密存储读入内存，通过匿名管道送给本机识别进程，不产生 WAV 文件。测试完成后保留原来的到期策略。

## 运行

在项目根目录用 PowerShell 运行。下面沿用这台测试机 D 盘上的独立运行环境。其他电脑请把路径换成可信的本地 Python、模型目录和 llama.cpp 程序。无需账号或联网。

```powershell
$models = 'D:\MORAI-Models\open-speech'
$python = Join-Path $models 'runtime\python\python.exe'
$llama = Join-Path $models 'runtime\llama\llama-server.exe'
node tools/replay-speech-sample.mjs --status
node tools/replay-speech-sample.mjs --open --root $models --python $python --server $llama --joint --layouts near --text
node tools/replay-speech-sample.mjs --open --root $models --python $python --server $llama --joint --layouts phone --text
```

给命令加上 `--reference 路径` 可对照单独准备的 UTF-8 目标文本。也支持 `--reference -` 从标准输入读取。程序在所有模型进程退出后才读取目标文本。评分忽略空白和标点，统一部分口述数字。请单独检查版本分隔符、百分号、单位、否定、动作对象和英文技术名词。

| 选项 | 作用 |
| --- | --- |
| `--layouts near` | 根据整段 PCM 的分位音量估计近讲阈值，保留前后缓冲，弱对比时保留整段。此实验策略不区分声纹，可能漏掉轻声或收进同音量旁白。 |
| `--layouts phone` | 只复用存档里的起止时间。手机原先选择分段的影响仍在。手机稿和电脑历史复核稿均不送入模型。 |
| `--layouts full` | 每 22 秒切分，覆盖所有静音和旁白。可用逗号组合多种布局。 |
| `--asr` | 逗号分隔。Zipformer 的 small、large、stream 各支持 greedy 和 modified，例如 large-modified。OWSM 的 ctc 和 ow 各支持 zho 和 cmn，例如 ctc-zho。 |
| `--editors apertus,olmo` | 逐个启动本机 llama-server。禁用代理、重定向和网页界面，使用临时密钥和回环地址。命令结束时关闭自己启动的进程。 |
| `--joint` | 使用同一时间范围的三份独立识别稿，加入项目已有的通用技术词，默认交给 Apertus。只选 near 时默认 large-modified、ctc-cmn、ow-zho。其他布局默认 large-modified、ctc-zho、ow-cmn。多布局比较时共用同一组识别器。可用 --asr 显式指定。 |

不带 `--joint` 时，默认只跑 CPU 版 large-modified，除非显式指定整理模型。多路模式中，首路提供主稿，另两路使用不同架构的 CUDA 模型。模型按顺序运行，减少显存占用。两个复听模型同意版本分隔符且数字序列不变时，校验通道可恢复版本号。候选通道还校正三路原稿称谓一致但整理后整体变换的情况。称谓、词库和分段参数在同一测试样本上做过探索，不能用这份录音评估泛化能力。

**人工核对稿**保留生成模型的建议，可能出现无根据的术语、漏词或改义。**校验稿**按相邻文字重建边界，再逐段检查数字、否定、操作对象和改动幅度。定位失败或输出截断时保留相应原稿。两种结果都只供本机对照，命令不发送消息，不写入编辑器。

## 文件与依赖

模型版本、来源和散列见 [open-models.json](../tools/speech/open-models.json)。目录结构为模型根目录下的短名称子目录，每个文件取上游路径末尾的文件名。下载 URL 使用 `https://huggingface.co/{source}/resolve/{revision}/{path}`。启动前校验 LFS 文件的 SHA-256 或普通文件的 Git blob ID。GGUF 转换件分别来自 Unsloth 和 LM Studio Community，原始模型是 Swiss AI Apertus 8B Instruct 2509 和 Ai2 OLMo 3 7B Instruct。训练数据与代码的可查性需和权重许可分开审查。

实际环境使用 Python 3.11、NumPy 1.26.4、sherpa-onnx 1.13.5、ESPnet 202511、PyTorch 与 torchaudio 2.7.1+cu126、librosa 0.10、typeguard 2.13、torch-complex、sentencepiece、PyYAML 和 llama.cpp b13413 Vulkan。OWSM 需要支持 BF16 的 CUDA 显卡。此处使用 ESPnet 原生组件、官方配置和权重，普通 OWSM 使用无时间戳贪心解码，CTC 采用逐帧最大概率并去重。对比运行不要并行抢占同一块显卡。
