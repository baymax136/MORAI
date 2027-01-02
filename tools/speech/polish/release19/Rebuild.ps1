# Assemble the selected 1.9 release from the pinned 1.8 installation.
[CmdletBinding()]
param(
    [string]$ModelsDir = 'D:\MORAI-Models',
    [string]$Training,
    [string]$ParentDir,
    [string]$Python,
    [string]$Runtime,
    [string]$WorkDir = 'D:\Temp',
    [string]$Destination,
    [string]$Manifest
)
$ErrorActionPreference = 'Stop'
$project = Split-Path -Parent $PSScriptRoot
if (!$Python) { $Python = Join-Path $ModelsDir 'open-speech\runtime\python\python.exe' }
if (!$Runtime) { $Runtime = Join-Path $ModelsDir 'morai-polish\runtime' }
if (!$Manifest) {
    $Manifest = Join-Path $project '..\..\..\evaluation\deployment.json'
    if (!(Test-Path -LiteralPath $Manifest -PathType Leaf)) {
        $Manifest = Join-Path $ModelsDir 'morai-polish-19\evaluation\deployment.json'
    }
}
$Manifest = (Resolve-Path -LiteralPath $Manifest).Path
$Python = (Resolve-Path -LiteralPath $Python).Path
$WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path
if ($Destination) {
    $Destination = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Destination)
    if (Test-Path -LiteralPath $Destination) { throw "目标已存在 $Destination" }
}
$oldTemp, $oldTmp = $env:TEMP, $env:TMP
# 早期过渡窗口默认请求自动选择。没有 CUDA 时，旧版会把成功的
# CPU 加载计为一次降级，关闭可选提示。仅对临时过渡窗口明确传递
# 已验证可用的 CPU 后端。所有推理文件和最终窗口都使用锁定源码。
function Test-MoraiIntermediateWindow {
    param([string]$HomeDir, [bool]$CpuOnly)
    if (!$CpuOnly) {
        & "$project\v19\buildPlus19.ps1" -HomeDir $HomeDir -ModelsDir $ModelsDir
        return
    }
    $stage = (Resolve-Path -LiteralPath $HomeDir).Path
    if ((Split-Path -Parent $stage) -ne $taskRoot -or (Get-Item -LiteralPath $stage).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "过渡目录不在本次工作目录内"
    }
    $file = Join-Path $stage 'Preview.cs'
    $original = [IO.File]::ReadAllBytes($file)
    $encoding = [Text.UTF8Encoding]::new($false, $true)
    $source = $encoding.GetString($original)
    $arg = 'local.py --preview"'
    if ([regex]::Matches($source,[regex]::Escape($arg)).Count -ne 1) {
        throw '过渡窗口启动参数不符'
    }
    try {
        [IO.File]::WriteAllText($file,$source.Replace($arg,'local.py --preview --backend cpu"'),$encoding)
        & "$project\v19\buildPlus19.ps1" -HomeDir $stage -ModelsDir $ModelsDir
    } finally {
        [IO.File]::WriteAllBytes($file,$original)
    }
}

$unique = 'morai-polish-build-' + [guid]::NewGuid().ToString('N')
$task = New-Item -ItemType Directory -Path (Join-Path $WorkDir $unique)
$taskRoot = $task.FullName
try {
    $env:TEMP = $taskRoot
    $env:TMP = $taskRoot
    $a = Join-Path $taskRoot 'base'
    $b = Join-Path $taskRoot 'second'
    $c = Join-Path $taskRoot 'third'
    $d = Join-Path $taskRoot 'fourth'
    $desktop = Join-Path $taskRoot 'desktop'
    $r6 = Join-Path $taskRoot 'assessed'
    $e = Join-Path $taskRoot 'delivery'
    $probe = & $Python -B -X utf8 -c "import sys; sys.path.insert(0,sys.argv[1]); import torch; print(int(torch.cuda.is_available()))" $Runtime
    if ($LASTEXITCODE -or $probe -notin @('0','1')) { throw '无法确定重建验证后端' }
    $cpuOnly = $probe -eq '0'
    if ($cpuOnly) {
        if (!$ParentDir) { $ParentDir = Join-Path $ModelsDir 'morai-polish-18' }
        if (!$Training) {
            $Training = Join-Path $project '..\..\..\weights'
            if (!(Test-Path -LiteralPath $Training -PathType Container)) {
                $Training = Join-Path $ModelsDir 'morai-polish-19'
            }
        }
        $Training = (Resolve-Path -LiteralPath $Training).Path
        $ParentDir = (Resolve-Path -LiteralPath $ParentDir).Path
        $Runtime = (Resolve-Path -LiteralPath $Runtime).Path
        & $Python -B -X utf8 -u "$project\v19\offline19.py" $Runtime build $taskRoot $ParentDir $Training --output $a
        if ($LASTEXITCODE) { throw '基础版重建失败' }
        Test-MoraiIntermediateWindow $a $true
    } else {
        & "$project\v19\rebuild19.ps1" -WorkDir $taskRoot -ModelsDir $ModelsDir -Python $Python -Runtime $Runtime -Training $Training -ParentDir $ParentDir -Destination $a
    }
    & $Python -B -X utf8 "$project\review19\assemble.py" $a $b --rebuild
    if ($LASTEXITCODE) { throw '第二阶段重建失败' }
    & $Python -B -X utf8 "$project\quality19\harden.py" $b $c --rebuild
    if ($LASTEXITCODE) { throw '第三阶段重建失败' }
    Test-MoraiIntermediateWindow $c $cpuOnly
    & $Python -B -X utf8 "$project\advance19\assemble_trial.py" $c $d --rebuild
    if ($LASTEXITCODE) { throw '第四阶段重建失败' }
    & $Python -B -X utf8 "$PSScriptRoot\desk.py" $d $desktop
    if ($LASTEXITCODE) { throw '桌面版重建失败' }
    & $Python -B -X utf8 "$project\assess19\rebuild19.py" $desktop $r6
    if ($LASTEXITCODE) { throw '原声复核版重建失败' }
    & $Python -B -X utf8 "$project\tuning19\overlay.py" $r6 $e
    if ($LASTEXITCODE) { throw '保真与延迟优化版重建失败' }
    & "$project\v19\buildPlus19.ps1" -HomeDir $e -ModelsDir $ModelsDir
    & $Python -B -X utf8 "$PSScriptRoot\certify.py" $e $Manifest --rebuilt
    if ($LASTEXITCODE) { throw '离线重建产物与发布清单不一致' }
    if ($Destination) {
        if (Test-Path -LiteralPath $Destination) { throw "目标已存在 $Destination" }
        $null = New-Item -ItemType Directory -Path $Destination
        Get-ChildItem -LiteralPath $e -Force | Copy-Item -Destination $Destination -Recurse
        & $Python -B -X utf8 "$PSScriptRoot\certify.py" $Destination $Manifest --rebuilt
        if ($LASTEXITCODE) { throw '导出后校验失败' }
        Write-Output "已校验并导出到 $Destination"
    }
} finally {
    $env:TEMP, $env:TMP = $oldTemp, $oldTmp
    if (Test-Path -LiteralPath $taskRoot) {
        $resolved = (Resolve-Path -LiteralPath $taskRoot).Path
        $expected = [IO.Path]::GetFullPath((Join-Path $WorkDir $unique))
        if ($resolved -ne $expected -or (Get-Item -LiteralPath $resolved).Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "临时目录已变动，保留现场 $resolved"
        }
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
