# 复现与结果范围

## 数字连写修正和本地模型试验

本次运行组件摘要和附加结果见 `evaluation/notation20.json`。保留的 `evaluation/results.json` 和 `evaluation/timing.json` 对应补丁前的 2.0。旧表中的整套录音和延迟未重新测量。补丁更新 `local.py`、`polish19.py`、`audio19.py` 的输出路径并加入 `notation20.py`，模型参数和桌面程序不变。

在下文所述的重建环境中运行以下命令。第一条只需 Python，由本机运行脚本加载，不访问录音设备。第二条会使用 CUDA。如需验证 WAV，可加 `--wav` 和内容为“跟说把四B进行横向对比”的合成语音文件路径。针对补丁实测使用本机 Windows Huihui 语音，格式为 PCM16、单声道、16 kHz。该检查要求本机 Qwen 最终能定位产品名。

```powershell
.\run20.ps1 check_notation.py $model
.\run20.ps1 check_notation.py $model --session
$server="$root\open-speech\runtime\llama\llama-server.exe"
foreach ($suite in 'new','legacy') {
    .\run20.ps1 textbench.py $w $model $parent $say 2.0 $suite verify
    foreach ($size in '1.7B','4B','9B') {
        .\run20.ps1 local_models20.py $w $model $say $server $size $suite verify
    }
}
```

最后两层循环是可选对照。请使用没有同名答卷的临时目录。需要同级 sayit 中已有的对应 GGUF。测试脚本校验指定权重，启动仅绑定 127.0.0.1 且带临时密钥的 llama.cpp，关闭网页界面，使用已有自编题，退出时关闭进程。新题用各模型独立作答后再模拟筛选。旧题仅对改口预览中保留原话、存在撤回提示并通过前置保护的句子调用模型。筛选不读取答案或分类。新题热机耗时来自首轮串行请求，未计载入和额外样例。后续复测耗时随负载变化。检查正常不会为用户启用额外模型。

参考 [说吧模型说明](https://modelscope.cn/models/henjicc/SayIt-Polish-v2.2/resolve/master/README.md)、[权重校验值](https://modelscope.cn/models/henjicc/SayIt-Polish-v2.2/resolve/master/SHA256SUMS.txt)、[llama.cpp](https://github.com/ggml-org/llama.cpp)。模型说明标注 Apache-2.0，使用和分发时还需分别核对运行时和其他组件的许可。

## 原有 2.0 测试环境

运行目录是 `D:\MORAI-Models\morai-polish-20`。已保留 1.9。使用源包时，将 `previous` 下的 1.9 源码包展开到一个独立工作目录，再将 2.0 源包的 `tools` 目录按原层次覆盖到同一个工作目录。命令在 `tools\speech\polish\v20` 下执行。本次使用 1.9 锁定源码，未修改 1.9 的安装文件。

## 从现有 1.9 重建

需要本机已有的 1.9 运行目录及其 evaluation/deployment.json、共享 Python 环境、Vulkan、CUDA 和 Windows .NET Framework 4.8。构建检查 1.9 运行文件哈希后，才复制到独立目录。generator.json 的版本为 2.0，权重变体沿用 1.9。Windows 可执行文件编译时间戳可能不同。

```powershell
$w='D:\Temp\morai20-local'
$env:MORAI_TEST_WORK=$w
$env:TEMP=$env:TMP=$w
$root='D:\MORAI-Models'
$old="$root\morai-polish-19"
$parent="$root\morai-polish-18"
$say="$root\sayit"
$runtime="$root\morai-polish\runtime"
$model="$w\candidate"
.\run20.ps1 build20.py $old $model
.\compile20.ps1 -HomeDir $model
.\run20.ps1 smoke.py $model
```

为使用评测脚本，将 pyarrow 20.0.0、pypinyin 0.55.0、rapidfuzz 4.0.1、regex 2026.12.19 及本机通用库放在 `$w\dependencies` 或公共运行环境中。将已有的说吧 2.2.1 官方运行文件按原层次放在 `$w\sayit-bin`。4B 模型和 ASR GGUF 位于 `$say`。工作程序和权重需与旧版本 corpus18.json 中的校验值一致。没有附送第三方模型或真实录音。

## 录音评测

SpeechIO 取自 yuekai/speechio_test 固定修订 bdba6aa3daeddb2996eaa31c44bbdf633a07a31f。文件摘要见 origins.json 与 tuning19/speechio19.json。WenetSpeech 的 meeting、dev 文件来源和修订见 v19/sources19.py。只用于评测。请按数据源的授权条件取得并使用。初稿缓存仅用于内容配对，计时另读 WAV。相同系统在空目录中运行一次。工作目录应保留到全部系统跑完。执行完毕后按项目规则清理。

```powershell
$sets='16','09','08','19','14','M','23','07','06','13','02','N','D'
.\run20.ps1 fetch_audio.py $w 16 09 08 19 14 23 07 06 13 02
.\run20.ps1 ..\v19\sources19.py $w meeting dev
.\run20.ps1 meeting.py $w
$baseSets=$sets[0..10]
.\run20.ps1 samples.py $w $old $say @baseSets
.\run20.ps1 additional.py $w
.\run20.ps1 samples.py $w $old $say N D
.\run20.ps1 audio_eval.py $w $model $say $parent 2.0 p20 @sets
.\run20.ps1 audio_eval.py $w $old $say $parent 4B s4 @sets
.\run20.ps1 audio_eval.py $w $old $say $parent 1.9 p19 16 09 08
```

## 文字和延迟

```powershell
foreach ($suite in 'legacy','new') {
    .\run20.ps1 textbench.py $w $model $parent $say 2.0 $suite final
    .\run20.ps1 textbench.py $w $old $parent $say 1.9 $suite p19
    .\run20.ps1 textbench.py $w $old $parent $say 1.8 $suite p18
    .\run20.ps1 textbench.py $w $old $parent $say 4B $suite s4
}
.\run20.ps1 context_eval.py $w $model p20
.\run20.ps1 context_eval.py $w $old p19
.\run20.ps1 quality20.py $w $model
.\run20.ps1 timing_eval.py $w $old $say $runtime p19 16
.\run20.ps1 timing_eval.py $w $model $say $runtime p20 16
.\run20.ps1 timing_eval.py $w $old $say $runtime 4B 16
.\run20.ps1 score20.py $w $model $old voice words context latency
```

旧题取自 tuning19 的 errand19、radio19，新题取自 unseen20.json。首测答卷仅用于对照，重建时只评分实际生成的答卷。计时使用实时识别初稿，首次启动与两段热身不进入分位数，每套系统顺序固定。语音质量分数使用单段识别接口，窗口延迟范围限于 18.95 秒以内的录音。长录音默认分段，边界可能影响结果。

## 校验

- 主结果见 evaluation/results.json。历史的两个 720 段分组按原 selector19 顺序逐项核对。1.9 第四组的中间进度只用于部分计时一致性核对，主质量分数取三个完整组。
- 先冻结候选版再测新增文字题。其后修正命名、最终极性、位置、撤回信息和数字边界，并单独复测。音频对比没有输入保护词，最后一处补丁只影响存在保护词时的分支。实测计时与终版抽查分别列出。
- 使用 `verify20.ps1` 核对部署目录。运行压缩包和源码包各有 SHA-256 清单。脚本不会将音频或识别结果发往外部。
