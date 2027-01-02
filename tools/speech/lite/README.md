# MORAI Lite 本地语音引擎

这是可选的实验引擎，适合普通话口述和软件开发场景。请核对英文名、数字、否定词和操作要求。应用保持原有默认选择。

| 阶段 | 实现 | 验证入口 |
| --- | --- | --- |
| P0 | 固定公开输入的版本和哈希，分开训练、开发、测试，单独管理授权样本 | `download.py`、`prepare.py`、`consent.py`、`qa_lite.py` |
| P1 | 用 CUDA 训练流式 RNN-T 联合网络，扩充中英文词表及预测器 | `train.py`、`vocabulary.py` |
| P2 | 在 GPU 上训练局部改写评分器，结合事实、指令和重复检查 | `edits.mjs`、`fit_edits.py`、`public/speech-lite.js` |
| P3 | INT8 编码器及联合网络、两端共用权重、离线导入、预热和删除 | `release.py`、`evaluate.mjs`、`ReplayLite.java` |

## 开放范围

当前 MORAI 应用代码遵循仓库的[双授权说明](../../../LICENSING.md)。已发布的语音包中 notice.txt 的 MIT 声明适用于当时的应用代码和小型纠错模型。识别模型从 [k2-fsa 的流式 Zipformer Small](https://huggingface.co/k2-fsa/icefall-asr-zipformer-wenetspeech-streaming-small/tree/26e0e0501af3b8b32da2e2a600ae350e114111d2) 微调而来，沿用 Apache-2.0。分发时随包保留 license.txt 和 notice.txt。原始训练配方见 [icefall](https://github.com/k2-fsa/icefall/tree/master/egs/wenetspeech/ASR)。上游 [WenetSpeech](https://www.openslr.org/121/) 标注 CC BY 4.0，需要填表获取访问密码。本项目复现微调时直接读取公开底座。

本轮微调采用 [Google FLEURS 简体普通话](https://huggingface.co/datasets/google/fleurs) 的训练分区和自编技术口述生成器。FLEURS 遵循 CC BY 4.0。训练阶段使用 [eSpeak NG](https://github.com/espeak-ng/espeak-ng) 合成补充语音。模型包不携带语料或合成器。上游各自的许可和获取流程仍然适用。这里提供改动、权重、数据来源、评测方法与训练配方，未对上游所有原始录音做逐条权属审计。

### 在本机使用

1. 桌面应用从环境变量 `MORAI_LITE_IMPORT` 指向的解压目录读取文件。未设置时读取数据目录下的 `speech-import/morai-lite`。启动包含这些改动的服务，再在配置中心的本地流式模型中选 MORAI Lite，点「从本机导入并启用」。导入会校验全部文件，原模型和原始导入包都保留。卸载用同一处的「删除」。
2. 安卓端在包含此代码的新版客户端中打开「安卓语音输入」，选择「极速」和 MORAI Lite，在管理引擎和模型中点「导入 ZIP」，用系统文件选择器打开 morai-lite.zip。首次使用还需已有的 sherpa-onnx 离线运行库。包与应用内校验表必须匹配，更新时使用新应用及配套包。旧版 APK 没有导入入口。
3. Lite 的 ASR 和纠错均在本地运行。手机 Lite 模式关闭配对复核、测试留样、声纹、外部标点和其他精修模型。桌面 Lite 强制纯本地并使用轻量规则标点。降噪沿用近讲开关，手机的强近讲允许短时较弱尾音延续。它没有做多人源分离。完整转写仍需要核对。
4. 日常解码使用 CPU。训练用的 PyTorch、CUDA、语料和模型缓存均无需随应用安装。桌面端沿用预加载，手机沿用前台预热、后台资源回收、低功耗和过热限制。外置模型不会随仓库提交或放进 APK。

## 离线验证

以下命令从仓库根目录运行，需要已有项目的 Node 依赖。所有目录都可以改成自己的位置。文件输入要求单声道 16 kHz PCM16 WAV。只转写时可省略对照文件。

```powershell
$pack = 'D:\MORAI-Models\morai-lite\files'
node tools/speech/lite/evaluate.mjs --pack $pack --wav D:\Temp\sample.wav --text
node tools/speech/lite/evaluate.mjs --pack $pack --wav D:\Temp\sample.wav --reference D:\Temp\expected.txt --report D:\Temp\scores.json
```

不提供 `--wav` 时，只读取已存在且未过期的本机授权测试录音。用 `--expect` 加录音 SHA-256 前缀可防止误用下一次录音。请勿将私有音频和逐字稿放入仓库。默认不会打印识别稿，只有 `--text` 会将文本输出到终端。对照文字仅在所有解码结束后读取，支持 `--reference -` 从标准输入传入。报告含本地音频摘要、耗时和总分，不含原文。

默认按波形能量切段。加 `--full` 可连续送入整段音频。加 `--beam` 启用四路束搜索。用 `--desktop $pack` 可额外回放桌面强近讲门控和实际流式接口。以下安卓模拟使用 JDK 21 执行应用的 SpeechFocus 和 SpeechWindow，模型在本机 Node 上运行。它不涵盖手机麦克风硬件、JNI、后台切换和真实手机性能。

```powershell
$java = 'mobile/android/app/src/main/java/com/huivos/morai'
javac -encoding UTF-8 -d D:\Temp\lite-classes "$java/SpeechFocus.java" "$java/SpeechWindow.java" tools/speech/lite/ReplayLite.java
node tools/speech/lite/evaluate.mjs --pack $pack --android D:\Temp\lite-classes --desktop $pack --reference D:\Temp\expected.txt
```

匹配率取 1 减字符编辑距离除以范本长度。先做 NFKC、口述数字和大小写归一，保留版本号中的点、百分号与正负号。技术词和数字另按多重集合计命中与多报，不代表它们在句子里的位置正确。录音包含重复、改口和非朗读内容时，范本匹配率与逐字转写正确率会有区别。首字指标指解码器第一次输出时已经送入的音频时长。后处理、网络时延、设备调度不在这个数内。

## 复现训练和打包

环境为 Python 3.11、支持 CUDA 12.6 的 NVIDIA 设备、Node 和已安装的项目依赖。建议使用单独虚拟环境和空工作目录。下载公开输入约 2.04 GB。缓存和训练临时目录应放在有余量的非系统盘。这里的配方不会读取手机留样目录。

```powershell
$work = 'D:\Temp\morai-lite-train'
$out = 'D:\MORAI-Models\lite-rebuild'
$env:TEMP = $env:TMP = 'D:\Temp'
$env:PIP_CACHE_DIR = 'D:\Temp\morai-lite-pip'
$env:CUDA_CACHE_PATH = 'D:\Temp\morai-lite-cuda'
$env:OMP_NUM_THREADS = '1'
$env:OPENBLAS_NUM_THREADS = '1'
py -3.11 -m venv D:\Temp\lite-venv
$py = 'D:\Temp\lite-venv\Scripts\python.exe'
& $py -m pip install torch==2.7.1 torchaudio==2.7.1 --index-url https://download.pytorch.org/whl/cu126
& $py -m pip install -r tools/speech/lite/requirements.txt
& $py -B tools/speech/lite/qa_lite.py
& $py -B tools/speech/lite/download.py $work
& $py -B tools/speech/lite/prepare.py $work
& $py -B tools/speech/lite/train.py $work
& $py -B tools/speech/lite/vocabulary.py $work
& $py -B tools/speech/lite/fit_edits.py "$work\speech-lite-model.js"
& $py -B tools/speech/lite/release.py $work $out
node tools/speech/lite/evaluate.mjs --work $work --pack "$out\files" --model base --model tuned --model mixed-fp --model release --reference D:\Temp\expected.txt
```

- 训练集包括 640 条真人、960 条合成样本，增加变速及弱背景人声。FLEURS 官方 dev 依据提示编号奇偶划分为开发和测试子集，分别选 40 条真人和 40 条独立合成样本。生成和加载时对原始音频及归一化文字检查重复。此测试不等于 FLEURS 官方测试榜。
- 冻结流式编码器和已有预测器。对联合投影指定行做 RNN-T 微调，数字行采用较小的更新幅度。开发集上以 65% 真人和 35% 合成错误率选择权重，真人字错率退化上限为 0.3 个百分点。随后扩充 37 个技术整词及其预测器嵌入，在另一组口述上下文上筛选。技术整词内部训练指标采用符号错误率，不能直接视为字符错误率。
- 评分器通过闭集纠错样本学习是否接受局部替换，在 JS 端执行量化小网络。候选还必须满足上下文、数字、操作和否定检查。语料模板有重复特征，程序生成的验证分数不能代替独立真人测试。
- 重新训练的文件哈希可能不同。默认打包将新校验表输出到目标文件夹。确定要让两端支持该版时，在新的空输出目录上运行 release.py 并加 `--update-app`，同步更新 JS 纠错权重、桌面校验表和安卓 LiteSignature.java，之后重新构建应用。不要跳过哈希检查。分发包提供模型和许可，应用内纠错权重随代码发布。
- 本地授权训练可用 `consent.py <独立目录> --enroll <短句.wav> --transcript <人工标注.txt> --consent-for-training`，再为 prepare.py 增加 `--private <独立目录>`。单段 1 至 11 秒，数值要按发音标注。该目录存储明文，需自行保护。`consent.py <独立目录> --withdraw <摘要>` 可撤回原样本。已训练的权重需要删除后重新训练。默认打包流程不分发私人训练模型。测试录音不会自动成为训练数据。
