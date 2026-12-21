# MORAI-Polish 1.9 的验证与重建

## 运行包

`MORAI-Polish-1.9.zip` 只带本版模型、代码、Windows 窗口和使用说明。ZIP 内的 `SHA256SUMS.txt` 覆盖其余成员。完整交付目录另有 `release.sha256`，包含评测报告和独立开发包。校验用整份文件的 SHA-256。`checkpoint` 是模型文件清单的组合摘要，和 ZIP 文件摘要、训练副本摘要各自独立。

在完整交付目录下可以运行以下只读校验。解压后的单个 ZIP 可把第一行中的清单名改为 `SHA256SUMS.txt`。

```powershell
Get-Content -LiteralPath .\release.sha256 -Encoding UTF8 | ForEach-Object {
    $expected, $name = $_ -split '  ', 2
    if ((Get-FileHash -LiteralPath $name -Algorithm SHA256).Hash -ne $expected) {
        throw "文件不一致 $name"
    }
}
```

## 独立开发包

`MORAI-Polish-1.9-source.zip` 包含源码、单独的训练副本、按模块的选择记录和精确版本的三个 Windows 开发库。主程序不读取开发包。重建需要完整 1.8 本机安装，含原 `release.sha256` 中的全部文件。仅用 1.8 的运行 ZIP 无法满足这个校验。不要把重建结果写入原安装目录。

下列示例在解压出的源码根目录执行。验证模式会把中间产物放在 D 盘临时目录，校验完自动清理。给定一个尚不存在的目标目录时才保留导出并编译窗口。没有 CUDA 时，脚本仅在两次临时过渡窗口的自检命令中明确传递 `--backend cpu`，避免旧预览器误判为后端故障。随后恢复临时窗口源码并校验模型与脚本，最终交付窗口不改启动参数。CPU 路径可重建和自检文字功能，原声复核仍需 CUDA。脚本接受 `-ModelsDir`、`-ParentDir`、`-Python`、`-Runtime`、`-Training`、`-WorkDir`、`-Manifest` 和 `-Destination`。默认从源码包根目录读取 `evaluation/deployment.json`。

```powershell
.\tools\speech\polish\release19\Rebuild.ps1 -WorkDir D:\Temp
.\tools\speech\polish\release19\Rebuild.ps1 -WorkDir D:\Temp -Destination D:\Temp\morai-polish-19-check
```

本机使用 x64 CPython 3.11.18、NumPy 1.26.4、PyTorch 2.7.1+cu126、ONNX Runtime 1.23.2、SciPy 1.17.1、SoundFile 0.14.0、ONNX 1.18.0、PyArrow 20.0.0、Safetensors 0.6.2。离线开发库包名与哈希见 `buildkit19.py` 和 `offline19.py`。开发包选取 ONNX、PyArrow 和 Safetensors 的运行文件并保留许可声明。解压到临时目录后由独立进程使用，进程退出后清理。已有 Python 和共享运行库仍需保留。编译窗口需 Windows 的 .NET Framework 4.x 编译器。

重建校验涵盖 18 个模块、529 个张量、7,496,830 个 FP16 元素。离线副本 `MORAI-Polish-1.9.safetensors` 大小为 15,043,004 字节。它只供开发和重建，不需要再加载进推理程序。

| 核验对象 | SHA-256 |
| --- | --- |
| 部署模型清单 | `f392c1698b9b74bee5e9627cbccf48e8d5fafa7f21808663e73364f647c64372` |
| 推理 Python 文件清单 | 见完整交付目录 `evaluation/deployment.json` 的 `files` 字段 |
| 训练副本 | `1c8282c1207487b6d88d95fe7b160c96364e60b45d13e81df9a8818036225f6d` |

`evaluation/deployment.json` 列出了交付时的运行文件和各自摘要。开发包中的 `release19/Rebuild.ps1` 先调用 `v19/rebuild19.ps1` 还原基础版，再依次执行 `review19/assemble.py`、`quality19/harden.py`、`advance19/assemble_trial.py`、`release19/desk.py`、`assess19/rebuild19.py` 和 `tuning19/overlay.py`。编译桌面程序后由 `release19/certify.py` 核对完整目录。单独重建基础版只会还原第一轮推理逻辑。

`shipcheck19.py` 从 1.8 与离线权重重建，逐个比较张量、模型文件、推理脚本和源代码入口。其中文字嵌入和锚模型共享已有字节，声学与生成图使用无损压缩。Windows 编译器的时间戳等可以改变新编译 EXE 的文件摘要。交付的原始 EXE 单独受清单校验。训练代码、构造数据的种子和选择轮次可供审计。重新训练、不同 GPU 或不同库版本不保证产生相同的浮点结果。

## 最新候选与新样本

本次交付使用 `--core`，覆盖已冻结的两套新文字题、五组新录音、早期原录音和历史测试集，另外单列已经完成的回归。完整历史批次与全部压力测试属于可选扩展，不计作本次已完成的样本。音频对照的一方是说吧 2.2.1 的本机 4B 文字处理器，使用相同的 Qwen3-ASR 初稿。音频按各系统能力进行复核。用户录音和逐条结果不随包分发。

`core_text.py` 只读取两套新题，使用和全量版相同的评分函数。`aggregates.py --core` 核验抽样清单、三方输入哈希、盲听记录与已完成的检查。`--rooms` 会额外核验上轮会议回归。计时在 300 段音频和 240 条文字上独立进行，内容评测与计时分别启动。时间差可能来自系统占用和驱动状态。

`evaluation/lock.json` 对应第七轮锁定的程序和评测。来源链依次记录在 `base-lock.json`、`review-lock.json`、`quality-lock.json`、`advance-lock.json`、`desktop-lock.json` 和 `final-lock.json`。第七轮沿用 1.9 已训练和打包的权重，更新原声核验、跨句参考、改口处理和识别调度。完整重建需执行上面的脚本。

1. `tuning19/collect_audio.py`、`speechio19.json` 和 `trial.json` 定义语料来源与去重。主测试采用 [SpeechIO 公开评测](https://github.com/SpeechColab/Leaderboard/blob/master/README.md)的八个分组，各取 360 段。数据的[固定版本](https://huggingface.co/datasets/yuekai/speechio_test/tree/bdba6aa3daeddb2996eaa31c44bbdf633a07a31f)单独获取。另用 [AliMeeting](https://www.openslr.org/119/) 中的 360 段近讲音频，排除已用时间和相邻保护区，保留会话分组。
2. `protocol.py` 锁定程序、筛选结果和内容摘要。先完成程序锁定，再编写两套新文字题。语音初稿与两次复听采用固定模型。盲听及改口判定由 `ears.py` 选取、绑定和封存。听辨者为助手，未进行外部双人复核。语音参考和口语语义的判定分别报告。
3. `native_replay19.py` 使用相同波形与同版本识别结果重放完整复核逻辑。真实执行与缓存重放的一致性由 `exercise.py` 和 `pipelinecheck19.py` 抽查。缓存仅用于内容测试。`budgets.py` 对照上一轮的原始模块，检查复听提前结束对多候选、平票、原文一致、只标记及允许自动插入等分支的影响。`exercise.py --crops` 另用原始音频核验这些分支。`paired_scores.py` 核对系统版本及输入后按来源汇总，主集按测试分组和说话人字段、近讲组按会议重采样。
4. `newtext.py` 对新旧样本执行保真、改口及只读候选测试，`safety.py` 单测保留和歧义表达。新增的 `rolecheck.py` 检查发件人与收件人、起点与终点、日期对应的活动和连续三次改口。涉及收货的高风险项仍计入应整理总数，单独统计保留原稿的数量。表示先后顺序的句子只允许保持原文，或仅删掉已明确撤回的一步并原样保留后续两步。连续缺字题由人工构造，完整区间还原、需确认候选和整句一致分开计数。
5. `timing.py` 与 `pair_timing.py` 用相同 WAV 和固定顺序计时。热机计时排除模型初始化，计入实际读取、识别和复核。`preparecheck.py` 在不同进程里重放同一段 WAV 的 PCM，模拟录音时长，不访问麦克风。它还单测放弃录音、CUDA 显存不足、多显卡余量不足、驱动查询超时、异常恢复及消息边界。首稿和最终结果计时从模拟录音结束时开始，窗口加载时长另列。`textspeed.py` 对两套新题各取六类、每类 20 条，在同一台机器用相同顺序请求三套文字后端。仅明确改口题使用改口模式。另测单次文字请求内的计算复用、数据隔离和异常恢复。
6. `tuning19/clause_probe.py` 复用 `v19/followtest19.py` 的切分规则，在两套新题中筛出含可用前文的条目。若错误出现在前半段或分句过短等，则不纳入配对。后句分别单独输入、附加只读前文输入，按规范化后句一致计分。此项在主测后追加。两版运行分别传入工作目录、1.8 目录、1.9 目录和版本号，汇总时用 `--clauses`。
7. `postHocViews` 在全部评分后测量两种整段识别是否能给出参考位置的缺字，不用于挑选最终输出。`afterDraft` 先对每条录音计算终稿和首稿时差，再按样本排序，P95 取第 ⌈0.95 × 样本量⌉ 项。额外时间占比按所有时差的和除以终稿总时间计算。
8. `release19/aggregates.py` 导出只含汇总和校验摘要的 `voice.json`、`written.json`、`timing.json` 与 `checks.json`。`tuning19/show19.py` 用相同汇总生成 `report.md` 和离线对比页面。以下命令在源码根目录执行，逐字节核对已发布的报告，不修改文件。

```powershell
& D:\MORAI-Models\open-speech\runtime\python\python.exe -B -X utf8 .\tools\speech\polish\tuning19\show19.py D:\MORAI-Models\morai-polish-19 --verify
```

## 基础测试与运行环境

1. `shipproof19.py` 复核来源、录音摘要、时间范围、训练排除与基线输入。`protocol19.json` 定义组别、抽样和指标。完整交付目录的 `evaluation/input-proof.json`、`evaluation/base-lock.json` 分别记录数据证据及冻结的版本、运行包与评分器。
2. `record19.py` 保留 Qwen3-ASR 1.7B Q5_K_M 的原声首稿和另外两次识别。`baseline19.py` 与 `bounded19.py` 调用本机 1.8 或说吧 4B。相同波形、语言和模型的识别结果允许复用。`bench19.py` 不读取参考答案来决定改动。`heldscore19.py` 联结实测结果并评分，`attributed19.py` 检查真正新增的短语及整句变化。
3. `realblocks19.py`、`sessionbench19.py` 和 `partscore19.py` 分开测短窗口与连续录音。`heldcascade19.py` 另测 4B 接收 1.9 已核验结果时的表现。`written19.py` 和 `followtest19.py` 评估文字及其前文变体。
4. `listenpanel19.py`、`timepanel19.py`、`intentpanel19.py`、`flowtrial19.py`、`maskpanel19.py` 和 `delta19.py` 的辅助复听与标注分开记录。`losscheck19.py` 额外检查仅格式变化和敏感字符串变化。`speed19.py` 使用真实 WAV 入口、按来源分层取固定样本，禁止把缓存回放耗时当作实时延迟。
5. `package19.py` 逐个检查模型大小、哈希和 ZIP 成员。按全量清单还可以验证本机交付结果。

本次未打包原始录音、单条真实语音的输出、受限数据、完整训练特征、逐段人工听写或商用进程。因此，离线重建和摘要检查可独立于语料完成。完整重跑语音基准还需要相应数据版本、前次实验清单、本机识别组件和说吧工作进程。复听评分也有主观性，不能通过文件校验复原判断。
