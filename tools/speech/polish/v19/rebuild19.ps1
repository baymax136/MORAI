# 用 1.8 的完整本地目录与单独的 1.9 训练权重，在本机离线验证或重建。
# 不传 Destination 时只验证。传入时会新建目录，禁止覆盖已有文件。
[CmdletBinding()]
param(
    [string]$ModelsDir = 'D:\MORAI-Models',
    [string]$Training,
    [string]$ParentDir,
    [string]$Python,
    [string]$Runtime,
    [string]$WorkDir = 'D:\Temp',
    [string]$Destination
)
$ErrorActionPreference = 'Stop'
if (-not $Python) { $Python = Join-Path $ModelsDir 'open-speech\runtime\python\python.exe' }
if (-not $Runtime) { $Runtime = Join-Path $ModelsDir 'morai-polish\runtime' }
if (-not $ParentDir) { $ParentDir = Join-Path $ModelsDir 'morai-polish-18' }
if (-not $Training) {
    $Training = Join-Path $PSScriptRoot '..\..\..\..\weights'
    if (!(Test-Path -LiteralPath $Training -PathType Container)) {
        $Training = Join-Path $ModelsDir 'morai-polish-19'
    }
}
$WorkDir = (Resolve-Path -LiteralPath $WorkDir).Path
$Training = (Resolve-Path -LiteralPath $Training).Path
$ParentDir = (Resolve-Path -LiteralPath $ParentDir).Path
$Runtime = (Resolve-Path -LiteralPath $Runtime).Path
$Python = (Resolve-Path -LiteralPath $Python).Path
foreach ($file in @("$ParentDir\release.sha256","$Training\MORAI-Polish-1.9.safetensors","$Training\training19.json","$Training\budget19.json")) {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "缺少重建输入 $file" }
}
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
$oldPath = $env:PYTHONDONTWRITEBYTECODE
try {
    $env:TEMP = $WorkDir
    $env:TMP = $WorkDir
    $env:PYTHONDONTWRITEBYTECODE = '1'
    $options = @('-B','-X','utf8','-u',"$PSScriptRoot\offline19.py",$Runtime)
    if ($Destination) {
        if (Test-Path -LiteralPath $Destination) { throw "目标已存在 $Destination" }
        $options += @('build',$WorkDir,$ParentDir,$Training,'--output',$Destination)
    } else {
        $options += @('verify',$WorkDir,$ParentDir,$Training)
    }
    & $Python @options
    if ($LASTEXITCODE -ne 0) { throw '离线重建校验失败，未通过的结果不可分发。' }
    if ($Destination) {
        & "$PSScriptRoot\buildPlus19.ps1" -HomeDir $Destination -ModelsDir $ModelsDir
    }
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    $env:PYTHONDONTWRITEBYTECODE = $oldPath
}
