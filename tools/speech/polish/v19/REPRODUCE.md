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

下列示例在解压出的源码根目录执行。验证模式会把中间产物放在 D 盘临时目录，校验完自动清理。给定一个尚不存在的目标目录时才保留导出并编译窗口。脚本接受 `-ModelsDir`、`-ParentDir`、`-Python`、`-Runtime`、`-Training`、`-WorkDir` 和 `-Destination`。

```powershell
.\tools\speech\polish\v19\rebuild19.ps1 -WorkDir D:\Temp
.\tools\speech\polish\v19\rebuild19.ps1 -WorkDir D:\Temp -Destination D:\Temp\morai-polish-19-check
```

本机使用 x64 CPython 3.11.18、NumPy 1.26.4、PyTorch 2.7.1+cu126、ONNX Runtime 1.23.2、SciPy 1.17.1、SoundFile 0.14.0、ONNX 1.18.0、PyArrow 20.0.0、Safetensors 0.6.2。离线开发库包名与哈希见 `buildkit19.py` 和 `offline19.py`。开发包选取 ONNX、PyArrow 和 Safetensors 的运行文件并保留许可声明。解压到临时目录后由独立进程使用，进程退出后清理。已有 Python 和共享运行库仍需保留。编译窗口需 Windows 的 .NET Framework 4.x 编译器。

重建校验涵盖 18 个模块、529 个张量、7,496,830 个 FP16 元素。离线副本 `MORAI-Polish-1.9.safetensors` 大小为 15,043,004 字节。它只供开发和重建，不需要再加载进推理程序。

| 核验对象 | SHA-256 |
| --- | --- |
| 部署模型清单 | `f392c1698b9b74bee5e9627cbccf48e8d5fafa7f21808663e73364f647c64372` |
| 推理 Python 文件清单 | `b34dc580a46450331224f70687041f1c92142a26ca00bbad633d38b652721318` |
| 训练副本 | `1c8282c1207487b6d88d95fe7b160c96364e60b45d13e81df9a8818036225f6d` |

`shipcheck19.py` 从 1.8 与离线权重重建，逐个比较张量、模型文件、推理脚本和源代码入口。其中文字嵌入和锚模型共享已有字节，声学与生成图使用无损压缩。Windows 编译器的时间戳等可以改变新编译 EXE 的文件摘要。交付的原始 EXE 单独受清单校验。训练代码、构造数据的种子和选择轮次可供审计。重新训练、不同 GPU 或不同库版本不保证产生相同的浮点结果。

## 对比测试

1. `shipproof19.py` 复核来源、录音摘要、时间范围、训练排除与基线输入。`protocol19.json` 定义组别、抽样和指标。完整交付目录的 `evaluation/input-proof.json`、`evaluation/lock.json` 分别记录数据证据及冻结的版本、运行包与评分器。
2. `record19.py` 保留 Qwen3-ASR 1.7B Q5_K_M 的原声首稿和另外两次识别。`baseline19.py` 与 `bounded19.py` 调用本机 1.8 或说吧 4B。相同波形、语言和模型的识别结果允许复用。`bench19.py` 不读取参考答案来决定改动。`heldscore19.py` 联结实测结果并评分，`attributed19.py` 检查真正新增的短语及整句变化。
3. `realblocks19.py`、`sessionbench19.py` 和 `partscore19.py` 分开测短窗口与连续录音。`heldcascade19.py` 另测 4B 接收 1.9 已核验结果时的表现。`written19.py` 和 `followtest19.py` 评估文字及其前文变体。
4. `listenpanel19.py`、`timepanel19.py`、`intentpanel19.py`、`flowtrial19.py`、`maskpanel19.py` 和 `delta19.py` 的辅助复听与标注分开记录。`losscheck19.py` 额外检查仅格式变化和敏感字符串变化。`speed19.py` 使用真实 WAV 入口、按来源分层取固定样本，禁止把缓存回放耗时当作实时延迟。
5. `package19.py` 逐个检查模型大小、哈希和 ZIP 成员。按全量清单还可以验证本机交付结果。

本次未打包原始录音、单条真实语音的输出、受限数据、完整训练特征、逐段人工听写或商用进程。因此，离线重建和摘要检查可独立于语料完成。完整重跑语音基准还需要相应数据版本、前次实验清单、本机识别组件和说吧工作进程。复听评分也有主观性，不能通过文件校验复原判断。
