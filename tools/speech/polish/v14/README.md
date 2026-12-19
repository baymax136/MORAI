# MORAI-Polish 1.4

本机普通话听写纠错的候选版本。从 1.3 检查点继续训练。四个 ONNX 文件合计 252,498,380 字节，沿用 758,989 字节的压缩读音和词频索引。语义词表包含在源码里，没有新增模型。PC 试用窗口处理已识别的文字，音频接口可复用配对电脑的现有识别器。

## 本机和独立试用

本机版本目录可直接启动 MORAI-Polish.exe，粘贴文字后按 Ctrl + Enter，可撤销修改。该窗口依赖本机已有的运行环境。独立使用可解压 ZIP，在解压目录中用标准 CPython 3.11 运行以下示例。

```powershell
python -m pip install numpy==1.26.4 onnxruntime==1.23.2
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
'航站楼可以托运行礼。' | python -B -X utf8 fourteenth.py
python -B -X utf8 verify.py
```

```python
from pathlib import Path
from fourteenth import Editor
model = Editor(Path("."), threads=4)
model.warm()
print(model.polish("帮我核对邮箱里的邮件。"))
parts = [{"text":"我刚想", "start":0, "end":1040},
         {"text":"我刚想到那个地方。", "start":1390, "end":4220}]
plan = model.plan(parts)
print(plan)
print(model.analyze(" ".join(r["text"] for r in parts),segments=parts))
```

## 选择性复听

分段时间用毫秒绝对位置。输入音频为单声道 16 kHz 小端 PCM16。使用 JSONL 常驻进程时先传 `{"planOnly":true,"segments":[...]}`。传回的 plan 包含候选原始下标 i、时长 ms 以及原因。没有候选可直接走文字整理。音频和转写仅交给本机可信进程。

```js
import {selective, guardDecoder} from './acoustics14.mjs';
const guard = guardDecoder(decode);
const reviews = await selective(segments, pcm, plan, guard.run);
// 将 reviews 交给调用端。与同一份原稿、时间戳和音频一起核验。
// 在关闭原生解码器之前等待最后一次底层任务结束。
await guard.drain();
```

每个原生解码器共享一个 guard。decode 接收 Float32Array 并返回文字或 Promise。默认每次最多 3 段、合计 14.5 秒音频、最多等待 3.8 秒。已启动的底层推理可能在截止时间后继续运行。不要在返回文字的关键路径上同步释放它。应用关闭前需等待 drain。超时后未完成的证据不参与仲裁。收尾命令行示例为离线运行，会等待清理完成才退出。空计划会跳过原生识别器加载。

另一条 JSONL 消息传入 text、segments、PCM 的 Base64 字段 pcm16 和 reviews，可选 terms。或者通过 Python 的 `model.analyze(text,segments=parts,pcm=raw_bytes,reviews=reviews)` 直接调用。只有局部可定位、两次解码一致且符合发音及上下文条件的替换才进入合并。两遍小幅变速解码来自同一个 ASR，不能当成两台独立引擎。录音摘要防止错用缓存，不验证数据来源。

已有客户端可在开始录音时调用 asr.ensure()，在需要时复用同一解码器。CLI 追加 --preload yes 可单列预加载耗时 loadMs，此时 reviewMs 不含首次加载。重复短语是特殊候选，必须两次完整复听都支持同一处删除，不能改变其余字符。

在 MORAI 项目根目录，指定个人分段 JSON 数组路径 $parts 和 PCM 文件路径 $pcm 可运行完整演示。

```powershell
$homeDir='D:\MORAI-Models'
node tools/speech/polish/v14/listen14.mjs --model "$homeDir\morai-polish-14\model" --python "$homeDir\open-speech\runtime\python\python.exe" --packages "$homeDir\morai-polish\runtime" --segments $parts --pcm $pcm
```

## 能力与边界

- 结合词义库、前后邻词和小模型的正反两次判断处理真实词之间的混淆。语境证据不足、出现引述、否定或互相矛盾时倾向保留。对开放词汇和隐含语义仍会漏改。运行时不读取测试用例。
- 真实训练数据按片段摘要核对。以 Qwen3-ASR 0.6B 转写为输入。通过对齐获取音近词候选及其反向保留样本，也使用口语停顿修复与自然原句保护样本。模型训练未使用个人录音或说吧输出。
- 1.4 的两阶段开发集与训练集共用排除记录。`language` 和 `phonetic` 是为复用早期数据重新生成的历史登记表，不能与本轮分割作为同一个实验计算。新评测会检查与所有登记表的整句重合。检查不到基础预训练阶段可能接触过的内容。
- 生成器是 mT5-small 的派生模型。详见 NOTICE.txt 和各附带许可证。语音数据分别来自 FLEURS 普通话、ASCEND，包含自定义片段选取与删除位置。代码、权重、数据的许可分别适用。另备的 ASR、说吧及公开录音不随包分发。

## 复现训练与独立对比

在 MORAI 仓库用 PowerShell 7 运行。环境沿用 tools/speech/polish/requirements.txt、soundfile、pyarrow 20.0.0 和支持 BF16 的 PyTorch 2.7.1+cu126。Node 使用项目依赖和既有 0.6B ASR。上一版目录 $old 含训练检查点、模型和评测摘要。归档内 recipe 是源码快照，音频工具还需要项目原有的 lib、模型和依赖。临时目录需单独创建并在任务结束时清理。

```powershell
$src=Join-Path $pwd 'tools\speech\polish'
$d="$src\v14"
$old='D:\MORAI-Models\morai-polish-13'
$w=Join-Path 'D:\Temp' ('morai-rebuild14-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $w
$o="$w\release"
New-Item -ItemType Directory -Path $o
$env:TEMP=$env:TMP=$w
$env:PYTHONDONTWRITEBYTECODE='1'
$env:PIP_CACHE_DIR="$w\pip"
$env:CUDA_CACHE_PATH="$w\cuda"
$env:TORCH_HOME="$w\torch"
$env:PYTHONPATH="$d;$src\v13;$src\v12;$src\v11;$src\v10;$src\v9;$src\v8;$src\v7;$src"
foreach ($n in 'readings','runtime'){Copy-Item "$old\model\readings.gz" "$w\$n.gz"}
python -c "from pathlib import Path;from train import fetch;fetch(Path(r'$w\mt5'),True,True)"
python "$src\v10\conversations.py" $w
python "$src\v9\talk.py" $w
foreach($i in 0,1,2){
  python "$src\v10\harvest.py" $w $i
  node "$src\v10\record10.mjs" $w "live$i"
  python "$d\mine14.py" $w $i
  node "$d\decode14.mjs" $w "mine$i"
}
python "$src\v11\labels11.py" $w
node "$src\v11\record11.mjs" $w focus11
foreach($v in 12,13){
  python "$src\v$v\session$v.py" $w
  node "$src\v$v\record$v.mjs" $w "session$v"
}
python "$d\readings14.py" $w train
foreach ($i in 0,1){node "$d\decode14.mjs" $w read-train $i}
python "$d\train14.py" $w $old
python "$d\train14.py" $w $old --paired
foreach($stage in 'meaning','paired'){
  $folder=if($stage -eq 'meaning'){'candidate'}else{'adapted'}
  $choice=if($stage -eq 'meaning'){'dev-choices'}else{'ctx-choices'}
  $lock=if($stage -eq 'meaning'){'safety'}else{'ctx-safety'}
  python "$d\export14.py" $w $old "$w\$folder" --stage $stage
  python "$d\verify.py" "$w\$folder"
  python "$d\choose14.py" "$w\$folder" $old $w "$w\$choice.json"
  python "$d\choose14.py" "$w\$folder" $old $w "$w\$lock.json" --stress
}
python "$d\freeze14.py" $w $old $o
python "$d\preview.py" $o
python "$d\package.py" $o
```

对照环境需独立准备本地说吧 2.2.1 解包目录、SayIt-Polish v2.2 4B Q4_K_M 和 Qwen3-ASR 1.7B Q5_K_M，比较程序核验文件摘要。真实语音统一使用同一份 ASR 初稿。说吧以中文听写模式运行。常规 1.3 和 1.4 均关闭可选双遍复听，1.4 的音频结果另列。在两个 ASR 都选中了同一段的情况下，复用该段复听结果。

```powershell
$bin="$w\sayit"
$say='D:\MORAI-Models\sayit'
python "$d\readings14.py" $w test
python "$d\session14.py" $w
foreach($k in 'session14','read-test'){node "$d\decode14.mjs" $w $k}
foreach($k in 'session14','read-test','text'){python "$d\controls14.py" $w $bin $say $k}
python "$d\plans14.py" $w $old
foreach($k in 'session14','read-test'){node "$d\listen_eval14.mjs" $w $k}
python "$d\separation14.py" $w $o
python "$d\bench14.py" $w $old $o
foreach($k in 'session14','read-test'){node "$d\listen_eval14.mjs" $w $k --warm}
python "$d\warm14.py" $w $o
node "$d\spoken14.mjs" $w
python "$d\spoken_score14.py" $w $old $o $bin $say
python "$d\latency14.py" $o $old $bin $say
node --test "$d\acoustics14.test.mjs"
```

上述命令使用最终推理代码。历史评测增加了重复片段核验，并保存了第一次结果 initial.json。postcheck14.py 仅用于这次历史运行从初始代码更新到最终代码，正常训练不调用。listen_eval14.mjs --reuse 可以复用相同录音、相同时间段和相同初稿的既有复听结果。

个人回放需本机用户已授权保存的测试录音，使用原客户端数据目录，恢复原有 TEMP 后再运行 replay14.mjs。必须提供录音校验前缀并通过标准输入提供独立参考稿。输出 comparison.json 只含摘要。review.mjs 从个人与公开评测汇总生成本地 HTML。个人录音不随包提供，也不向说吧上游服务发送数据。训练和运行环境、GPU 负载及采样均可能影响复现结果。
