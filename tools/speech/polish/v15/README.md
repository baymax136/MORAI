# MORAI-Polish 1.5

MORAI 的中文听写后处理实验版。本轮保留 1.4 的主讲人、停顿和旧版整理接口，新增从通用中文 BERT 微调的逐字纠错模型。代码按原项目约定发布，模型和语料另有许可。详见 [NOTICE.txt](NOTICE.txt)。本包没有 ASR 引擎、说吧程序、说吧权重或用户录音。

## 离线试用

在打包目录所在的开发机上，启动 MORAI-Polish.exe，粘贴文字后按 Ctrl + Enter。窗口支持逐处还原，依赖同机的 Python、ONNX Runtime 和同级模型目录。独立 ZIP 需解压，在根目录使用 Python 3.11 。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
'我用手记拍了一张照片。' | python -B -X utf8 fifteenth.py
python -B -X utf8 verify.py
```

```python
from pathlib import Path
from fifteenth import Editor
editor = Editor(Path("."), threads=4)
editor.warm()
editor.semantic.load()
print(editor.analyze("请查看这家医院的挂耗时间。"))
print(editor.analyze("这是他写的旅行手记。", terms=["旅行手记"]))
```

原始输入可自行保存以提供撤销。窗口不请求麦克风。模型加载可在录音前并行完成。推理用 CPU，将半精度及整型存储的权重恢复到浮点计算，实际内存占用会高于磁盘体积。五个 ONNX 文件合计 249,850,996 字节。新增字符索引为 94,683 字节，原读音索引为 758,989 字节。

## 推理边界

- 保留 1.4 处理口误、停顿及已知词义的功能。新语义模型从 7,374 个符号里预测可替换字，沿用已有读音和词频索引给同音候选排序。没有增加指定词对或业务关键词表。对于主体指代、引述、数字、否定词、专业名词和操作条件，可能选择保留原稿。
- 字符模型分别读取原句、遮盖候选位置的句子和替换后的句子。相互矛盾时放弃修改。每个窗口最多 92 字符，一次处理至多 24 个窗口，超过 3,072 字符时跳过此层。长文预览使用 document15.py。
- 毫秒时间轴和 16 kHz 单声道 PCM16 小端字节与 1.4 相同。先对 JSONL 进程传入 `{"planOnly":true,"segments":[...]}`，按计划在受信任的本地解码器中运行 acoustics14.mjs 的 selective。再传 text、segments、pcm16 的 Base64 字符串、reviews 及可选 terms。Python 接口接受 `editor.analyze(text, segments=segments, pcm=raw_bytes, reviews=reviews)`。音频摘要仅用于防止复用错误的片段。
- 复听沿用每次至多 3 段、14.5 秒录音和 3.8 秒等待上限。录音位置、两次解码、上下文重建必须互相支持，才允许补一个有左右锚点的漏字。同一个 ASR 两次解码不等同于两个独立模型。没有证据时不补字。超时后底层解码可能仍在执行，释放解码器前需等待 guard.drain()。脚本会等待退出。
- 复听演示从 MORAI 仓库运行。下列文件路径须指向同一次录音的分段数组和 PCM。其余参数须指向本地模型、Python 以及 ONNX Runtime 软件包目录。

```powershell
node tools/speech/polish/v15/listen15.mjs --python $python --packages $runtime --model $model --segments $segments --pcm $pcm --preload yes
```

## 训练与复验

在 MORAI 项目根目录，使用 PowerShell 7、仓库 Node 依赖、tools/speech/polish/requirements.txt、pyarrow 20.0.0、soundfile 和支持 BF16 的 CUDA 版 PyTorch。源代码包的 recipe 目录供追溯，语音工具还需要原仓库的 lib、public 及本机语音模型。准备完整 1.4 交付目录，以及本地 Qwen3-ASR 0.6B、Qwen3-ASR 1.7B Q5_K_M、说吧 2.2.1 解包目录、SayIt-Polish v2.2 4B Q4_K_M 和 Kokoro 中文语音。比较工具校验部分文件的 SHA-256。下例的 $bin 由调用方给定。

```powershell
$src=Join-Path $pwd 'tools\speech\polish'
$d="$src\v15"
$old='D:\MORAI-Models\morai-polish-14'
$say='D:\MORAI-Models\sayit'
$w=Join-Path D:\Temp ('rebuild15-'+[guid]::NewGuid().ToString('N'))
$o=Join-Path $w 'release'
New-Item -ItemType Directory -Path $o -Force
$env:TEMP=$env:TMP=$w
$env:TORCH_HOME="$w\torch"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PYTHONPATH="$d;$src\v14;$src\v13;$src\v12;$src\v11;$src\v10;$src\v9;$src\v8;$src\v7;$src"
Copy-Item "$old\model\readings.gz" "$w\readings.gz"
python -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
python "$d\fetch15.py" $w
python "$src\v10\conversations.py" $w
python "$src\v9\talk.py" $w
python "$src\v14\readings14.py" $w test
python "$d\corpus15.py" $w
python "$d\read15.py" $w
node "$d\decode15.mjs" $w actual15
python "$d\train15.py" $w
python "$d\train15.py" $w --real
foreach($k in 'open','real'){
  $f=if($k -eq 'open'){'candidate'}else{'adapted'}
  python "$d\export15.py" $w $old "$w\$f" $k
  python "$d\calibrate15.py" $w "$w\$f"
}
python "$d\freeze15.py" $w $old $o
python "$d\calibrate15.py" $w "$o\model" --final
Copy-Item "$w\quantization.json" "$o\quantization.json"
python "$d\verify.py" "$o\model"
python "$d\guard15.py" "$o\model" "$o\guard.json"
python "$d\preview.py" $o
python "$d\package.py" $o
```

权重选择使用 selection15.py 保留的初始提议方式。开发集上每修对一句加一分，每误改正常原句扣四分，每次改后仍不命中扣一分。两项扣分可同时发生，平分时选用真实 ASR 适配版。确定检查点后增加通用整词核验。最终推理代码和 --final 检查使用 semantic15.py。第一版初测分数见交付目录的 initial.json。开发集排序、批次和导出结果可能随运行环境改变。

```powershell
foreach($k in 'session15','read15'){
  node "$d\decode15.mjs" $w $k
  python "$d\controls15.py" $w $bin $say $k
}
python "$d\controls15.py" $w $bin $say text
python "$d\plans15.py" $w $old
foreach($k in 'session15','read15'){node "$src\v14\listen_eval14.mjs" $w $k --warm}
node "$d\spoken15.mjs" $w
# extra15.py 和 reserve15.py 取 $w\sayit 作为 $bin。解包到该目录即可。
python "$d\extra15.py" $w $say
python "$d\bench15.py" $w $old $o
python "$d\reserve15.py" $w $o $old $say
python "$src\v14\session14.py" $w
foreach($k in 'session14','read-test'){
  node "$src\v14\decode14.mjs" $w $k
  python "$src\v14\controls14.py" $w $bin $say $k
}
python "$d\legacy15.py" $w $old $o
python "$d\separation15.py" $w $o
python "$d\latency15.py" $o $old $bin $say
```

历史聊天文字经 transcript15.mjs 的标准输入单独评分，不随代码提供。标准输入 JSON 对象有 draft 与 reference 两个字段，位置参数顺序为 Python 路径、依赖目录、1.5 模型目录、1.4 模型目录、说吧程序目录、对照权重目录、输出 JSON。旧的个人录音已不可用。replay15.mjs 只适用于还有明确授权、指纹匹配且有效的本机录音，运行前需还原 TEMP。不要用历史文字结果代替音频结果。review.mjs 需要实际评测目录中的 initial.json 和 history.json。核验完成后清理临时录音、解压目录和缓存，保留最终交付目录。
