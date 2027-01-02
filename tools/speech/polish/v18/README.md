# MORAI-Polish 1.8

**推荐搭配为 Qwen3-ASR 1.7B Q5_K_M 与 1.8 保真模式。** 有完整录音时先转写。已校对一部分文字且明确知道中段或尾部断流时，可只补缺口。原声本身已缺失时，缺少充分线索的内容会留空或保持原稿。请核对人名、否定、金额、剂量和条件。

## 在本机使用

在发布目录双击 `MORAI-Polish.exe`。程序按需加载语音识别器，不需要启动服务器。左侧保留原稿，右侧显示建议稿。按 Ctrl + Enter 整理，使用“查看改动”和“还原此处”逐项审阅。输入变化会清空旧结果。复制由用户主动触发。

| 场景 | 操作 |
| --- | --- |
| 日常听写 | 空白状态点“导入 WAV”，保留默认勾选。支持 0.3 秒到 5 分钟的单声道或双声道 WAV，8–96 kHz。长录音在相对安静处分段。 |
| 拿到完整原声，需要修复一段受损稿 | 粘贴原稿，点“原声补漏”再选“从完整原声重转”。右侧重新识别整段，可能改变其他措辞。 |
| 只想补断流处 | 粘贴 2–160 字符单句，选择“中间断流”或“结尾截断”，导入对应的完整原声，最长 24 秒。相似度过低时拒绝拼接，存疑建议需手动确认。 |
| 纯文字跨句补漏 | 将前后句一起粘贴。上一句出现完整写法且缺口两侧吻合时，可以利用上文恢复部分 2–8 字缺口。 |
| 确定说话人主动更正 | 勾选“提取最终说法（试验）”。只提取明确的改口，仍需逐处审阅。长链反悔、多人对话、条件翻转是已知弱项。 |
| 可自由整理的文章 | 取消保真勾选后可精简重说。此模式与保真评测口径不同。 |

### 命令行

在发布目录打开 PowerShell，按需替换录音路径。`--backend` 仅决定文字推理后端。`--full` 请求逐段复听，会增加延迟。

~~~powershell
$py = 'D:\MORAI-Models\open-speech\runtime\python\python.exe'
& $py -B -X utf8 .\local.py --wav 'D:\录音\会议.wav' --json
& $py -B -X utf8 .\local.py --draft '我想了解低碳务平台的入驻流程。' --context '园区刚上线低碳技术成果转化服务平台。' --json
& $py -B -X utf8 .\local.py --explicit --draft '会议定在周二，不对，周三。'
& $py -B -X utf8 .\local.py --draft '我想了解低碳务平台的入驻流程。' --wav 'D:\录音\短句.wav' --loss internal --json
& $py -B -X utf8 .\verify18.py
~~~

`--jsonl` 接受逐行 UTF-8 JSON，对应字段有 `draft`、`context`、`mode`、`terms`、`wave`、`loss` 和 `full`。模式取 `faithful`、`explicit` 或 `tidy`。中断类型取 `internal`、`tail` 或 `redo`。返回 `text`、`spans`、`review`、`accepted`、`manual`、`suggestion` 等。差异下标使用 UTF-16，元组依次为原文起点、原文终点、输出起点和输出长度。带保护词时限制自动更改。发生错误时检查 `error` 与 `code`。请勿自动应用 `suggestion`。输入过长、说话人切换和语境不明确时建议人工分段。

### 部署与接口

- 本机目录下的 `model` 存放模型。发布 ZIP 为平铺结构，解压后请保留同一目录全部文件。Python 接口从 `delivery18` 导入 `Editor` 与 `revise`，传入含 `generator.json` 的模型目录。`Editor.analyze(text, context=previous)` 只使用单次请求提供的前文，最多取最后 160 字。`revise(editor, text)` 明确启用改口整理。旧实验入口仅供复现。
- 程序复用同级 `open-speech\runtime\python` 下的 Python 和 `morai-polish\runtime` 下的推理依赖，可用 `--runtime` 指定。文字模式需要 NumPy、ONNX Runtime，CUDA 路径另需兼容的 PyTorch。WAV 需 soundfile、独立 Qwen3-ASR GGUF，以及匹配的说吧 2.2.1 运行库。默认从同级 `sayit` 和 `sayit\runtime-2.2.1\target\release` 读取。`--sayit` 指向模型目录，`--asr-bin` 指向包含 `target` 的目录。加载前校验动态库和权重摘要。
- 包内不含 Python、Qwen3-ASR、说吧 4B、说吧运行库或真人录音。说吧 4B 仅用于对照。本机试用程序未注册为系统服务，也未更改 MORAI 客户端默认选项。
- `generator.json` 的 7 个模型文件合计 244,927,404 字节，和 1.7 纯文字版相同。另附的训练检查点是恢复头权重，已导入 `recovery.npz`，部署无需再加载副本。许可、第三方组件及数据来源参见 `NOTICE.txt`。训练、核验和对照步骤参见 `REPRODUCE.md`。

### 已知边界

1,100 段正常录音的默认结果与 1.7 纯文字版相同，613 条原本正确的初稿中有 1 条被误改。新组模拟断流中，75 处连续缺字，自动复听补回 20 处，明确告知断流类型时补回 53 处，整段重转后补回 70 处。这些复听成绩以保存了完整音频为前提。40 道独立改口确认题只命中 12 道。不要把试验模式直接接入付款、发消息或删除等自动操作。

