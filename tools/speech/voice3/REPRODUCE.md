# 复现实测

以下步骤适用于本机 Windows x64 环境。日常使用见 [使用说明](README.md)。测试不启动小模型训练。默认命令没有微信操作、麦克风录制或音频播放。

## 环境与校验

从仓库根目录用 PowerShell 7 执行。先按使用说明安装。测试用的是内置 Python 3.11.18、.NET Framework 4.8 和 16 GB 的 RTX 4080。$original 应指向本机参与对照的那一份 WAV。执行长测试时保持显卡空闲，关闭已打开的 3.0 窗口。每轮使用独立的 D 盘临时目录。

```powershell
$ErrorActionPreference = 'Stop'
$src = (Resolve-Path -LiteralPath '.\tools\speech\voice3').ProviderPath
$qa = Join-Path $src 'qa'
$root = 'D:\MORAI-Models'
$app = Join-Path $root 'morai-voice-30'
$py = Join-Path $root 'open-speech\runtime\python\python.exe'
$w = Join-Path 'D:\Temp' ('morai-v3-' + [guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($w)
$env:TEMP = $env:TMP = $w
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:HF_HUB_OFFLINE = '1'
$env:OPENBLAS_NUM_THREADS = '1'
$env:CUDA_CACHE_PATH = Join-Path $w 'cuda'
$OutputEncoding = [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$PSNativeCommandUseErrorActionPreference = $true
& $py -B -X utf8 "$qa\test_voice.py"
& "$src\build.ps1" -OutputDirectory $w -QA
```

install.ps1 校验共享模型与运行库。安装目录的 version.json 列出程序文件和模型的 SHA-256。qa/compare.py 为两套引擎分别生成代码标识。改动运行代码后请换新的工作目录，避免混用结果。说吧基线使用本机 SayIt-Polish v2.2 4B Q4_K_M 权重，按本机听写模板调用，同一段只提供同一份 Qwen3-ASR 初稿。

## 个人录音与合成口述

三组合成题分别在 qa/scenarios.json、qa/holdout.json 和 qa/independent.json 中。前两组参与过开发。第三组的题目和 PCM 在首次运行之前锁定。已经读取结果的系统版本不应继续以这批题做独立验收。合成使用 Windows OneCore 的 Huihui、Kangkang 和 Yaoyao。语音包版本变化可能影响生成音频的摘要。

```powershell
$original = (Resolve-Path -LiteralPath (Read-Host '本机原始 WAV 的完整路径')).ProviderPath
& "$qa\synthesize.ps1" -Work $w
& "$qa\synthesize.ps1" -Work $w -Holdout
& "$qa\synthesize.ps1" -Work $w -Independent
& $py -B -X utf8 "$qa\samples.py" $w $root $original
& $py -B -X utf8 "$qa\samples.py" $w $root $original --holdout
& $py -B -X utf8 "$qa\samples.py" $w $root $original --independent
```

下列桌面测试在隐藏窗口里走实际的 WPF 处理过程。real 以墙钟时间输入 100 毫秒一块的音频，最后触发手动结束。automatic、quick、patient 在末尾补 4 秒静音，分别用标准、快速和长停顿设置。files 读取合成 WAV。reviewfiles 额外核对每个复听片段与原始 PCM 逐字节一致。所有测试程序在输出成稿后自动退出。

```powershell
function Invoke-MoraiDesktopTest([string]$Mode,[string]$Log,[string[]]$Ids) {
    $argv = @($Mode,$w,$app,$root) + $Ids
    $quoted = @($argv | ForEach-Object { '"' + $_ + '"' })
    $p = Start-Process -FilePath "$w\VoiceQA.exe" -ArgumentList $quoted -WindowStyle Hidden -WorkingDirectory $w -PassThru -RedirectStandardOutput "$w\$Log.log" -RedirectStandardError "$w\$Log.err"
    $p.WaitForExit()
    if ($p.ExitCode -ne 0) { throw "检查 $w\$Log.err" }
}
$ids = @(1..20 | ForEach-Object { 'S{0:00}' -f $_ })
$stress = @(1..12 | ForEach-Object { 'H{0:00}' -f $_ })
$independent = @(1..16 | ForEach-Object { 'X{0:00}' -f $_ })
$focus = @('R01','S01','S16','S05')
Invoke-MoraiDesktopTest 'real' 'final' (@('R01') + $ids)
Copy-Item -LiteralPath "$w\stream.png" -Destination "$w\final-stream.png"
Copy-Item -LiteralPath "$w\result-R01.png" -Destination "$w\final-result-R01.png"
Invoke-MoraiDesktopTest 'automatic' 'autofinal' $focus
Invoke-MoraiDesktopTest 'quick' 'quick' $focus
Invoke-MoraiDesktopTest 'patient' 'patient' $focus
Invoke-MoraiDesktopTest 'automatic' 'autoMore' @($ids | Where-Object { $_ -notin $focus })
Invoke-MoraiDesktopTest 'files' 'held' $stress
Invoke-MoraiDesktopTest 'files' 'independent' $independent
Invoke-MoraiDesktopTest 'reviewfiles' 'review' @('S16','S18')
& $py -B -X utf8 "$qa\rivals.py" $w $root final.log rival.json
& $py -B -X utf8 "$qa\rivals.py" $w $root held.log hold-rival.json
& $py -B -X utf8 "$qa\rivals.py" $w $root independent.log independent-rival.json
```

另有直接加载安装版程序的测试。它在 STA 线程中创建窗口对象，不显示窗口，不使用麦克风和系统剪贴板。用 S03 测试 WAV 导入和复核，再对照逐字模式、还原、撤销和关闭行为。

```powershell
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
& "$fx\csc.exe" /nologo /platform:x64 /codepage:65001 /utf8output /target:exe /optimize+ "/r:$fx\WPF\PresentationFramework.dll" "/r:$fx\WPF\PresentationCore.dll" "/r:$fx\WPF\WindowsBase.dll" "/r:$fx\System.Xaml.dll" "/out:$w\ReleaseTest.exe" "$qa\Release.cs"
& "$w\ReleaseTest.exe" $root $w
```

## 公开真人录音与文字回归

使用 [SpeechIO 固定版本](https://huggingface.co/datasets/yuekai/speechio_test/tree/bdba6aa3daeddb2996eaa31c44bbdf633a07a31f) 和 [WenetSpeech 文件清单](../polish/v19/sources19.py)。本地 QA 依赖放到工作目录的 dependencies 下，本次版本为 pyarrow 20.0.0、pypinyin 0.55.0、rapidfuzz 3.14.3、regex 2025.11.3。仅用于评测。无需把公开音频和私人录音放进仓库。

准备 12 份 SpeechIO parquet，文件名是两位组号，位于 $w\media。再准备 $w\meeting.parquet 和 $w\dev.parquet。如果本机没有数据且有权使用，可通过下列两条下载命令按仓库记录的版本获取公开评测数据。已有文件时省略下载。

```powershell
$polish = Join-Path (Split-Path -Parent $src) 'polish'
$media = '16 19 17 21 14 09 08 13 23 02 07 06'.Split(' ')
& $py -B -X utf8 "$polish\v20\fetch_audio.py" $w @media
& $py -B -X utf8 "$polish\v19\sources19.py" $w meeting dev
```

其余步骤均为本地执行。prepare 逐文件核对摘要，按旧版选择器提取 PCM。recognize 重新生成初稿。比较器中的两种整理器均读取相同初稿。实际桌面程序中另有面向少量歧义的原声核对。score 会检查这批初稿均未触发它，若断言失败就要改用完整的音频链路再测。relisten 采集其他听法，分开计算复核提示的命中情况。endpoints 在 CPU 上单独测停顿，检测器按实际 100 毫秒采集粒度继续读完，统计第一次停录后仍有发声迹象的段数。后两项不能计入自动补漏。

```powershell
$panels = '16 19 17 21 M 14 09 08 13 23 02 07 06 N D'.Split(' ')
& $py -B -X utf8 "$qa\prepare.py" $w $root
& $py -B -X utf8 "$qa\recognize.py" $w $root @panels
& $py -B -X utf8 "$qa\relisten.py" $w $root @panels
& $py -B -X utf8 "$qa\endpoints.py" $w $root
foreach ($engine in 'sayit','voice') {
    & $py -B -X utf8 "$qa\compare.py" $w $root $engine @panels
    & $py -B -X utf8 "$qa\words.py" $w $root $engine
    & $py -B -X utf8 "$qa\words.py" $w $root $engine --legacy
}
& $py -B -X utf8 "$qa\score.py" $w $root
```

score 使用 1.9 的 evaluation/lock.json 和 2.0 的 evaluation/results.json 比对已测过的音频和初稿。字错率采用字级编辑距离除以总参考字数，比较之前统一字符宽度和大小写，忽略标点、空格和下划线。连续缺字按初稿和参考稿最短编辑对齐的一段连续删除计算，至少两个汉字，补全要求同一段字符在新对齐中完整连续匹配。旧文字题按题内参考稿比较。改口题额外判断关键事实是否存在且旧决定已去除。

额外的手动结束测量在末个语音帧之后留出 250 毫秒，再向上取整到下一个 100 毫秒采集块。本次得到原音频的前 62.5 秒。原文件不变。

```powershell
$early = Join-Path $w 'instant'
[void][IO.Directory]::CreateDirectory($early)
$last = (Get-Content -LiteralPath "$w\endpoints.json" -Encoding utf8 -Raw | ConvertFrom-Json).cases.R01.last
$take = 100 * [Math]::Ceiling(($last + 250) / 100)
$prefix = [byte[]]::new($take * 32)
[Buffer]::BlockCopy([IO.File]::ReadAllBytes("$w\R01.pcm"), 0, $prefix, 0, $prefix.Length)
[IO.File]::WriteAllBytes("$early\R01.pcm", $prefix)
$p = Start-Process -FilePath "$w\VoiceQA.exe" -ArgumentList @('real',$early,$app,$root,'R01') -WindowStyle Hidden -WorkingDirectory $w -PassThru -RedirectStandardOutput "$w\instant.log" -RedirectStandardError "$w\instant.err"
$p.WaitForExit()
if ($p.ExitCode -ne 0) { throw '检查手动结束测量日志' }
```

## 离线对比页

原录音的两份微信结果保存在本机 morai-polish-reference/2026-12-20/index.html 的 wx1 和 wx2 中。第二份是另一遍口述。新合成语音的微信输出来自获准的单次窗口实测，仅涵盖 S01 至 S20。qa/Cable.cs 是限定 VB-CABLE、题号和合成 WAV 摘要的辅助工具。下面的步骤只从本地报告恢复此前的合成结果，逐条核对 PCM 摘要，不开启微信或重新送测。没有原始观测记录就无法重建三方对比。不得用推测的文字或本地模型结果代替缺测值。

qa/assessment.json 每个条目依次记录评定、理由、证据摘要。评定字符按 MORAI、说吧、微信排列，未测微信的样本只有两个字符。A 为核对点通过，B 为仍需合并改口，C 为关键信息错误、不明确或未按逐字要求保留。若初稿、成稿、音频、题目或模式发生变化，report 会拒绝沿用旧评定。应逐条复核后再用 report.signature 对对应记录重新计算摘要。时间值不参与判读摘要。

以下命令重新生成安装目录中的本机私有报告。若要保留上次报告，请先将其归档到独立的本地目录。report 的最后一个参数用于按 SHA-256 校验并链接原 WAV，省略则不提供回听按钮。页面检查依赖仓库的 playwright-core 和本机 Chrome。自动测试始终静音并拦截播放，只验证能读取元数据、定位音频和切换样本。

```powershell
& $py -B -X utf8 "$qa\reuse_wechat.py" $w $root
& $py -B -X utf8 "$qa\report.py" $w $root $original
Copy-Item -LiteralPath "$w\final-stream.png" -Destination "$app\evaluation\实时初稿.png"
Copy-Item -LiteralPath "$w\final-result-R01.png" -Destination "$app\evaluation\成稿.png"
Copy-Item -LiteralPath "$w\review.png" -Destination "$app\evaluation\原声复核.png"
node "$qa\test_report.cjs" "$app\evaluation\index.html" $w
```

页面包含个人录音的转写和本机路径。metrics.json 仅保存统计、摘要、决策类别和时间。复现结束后只保留所需的正式报告，清理本轮专用临时目录的音频、答卷、临时程序、下载文件与页面测试缓存。
