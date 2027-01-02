param([Parameter(Mandatory=$true)][string]$HomeDir)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $HomeDir).Path
$info=Get-Content -LiteralPath "$target\model\generator.json" -Encoding utf8 -Raw | ConvertFrom-Json
if ($info.version -ne '2.0' -or $info.variant -ne '1.9' -or !(Test-Path -LiteralPath "$target\sound20.py")) {throw '请先构建 2.0 目录'}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$icon=Join-Path $PSScriptRoot '..\..\..\..\build\tray.ico'
$opts=@('/nologo','/target:winexe','/optimize+','/codepage:65001','/r:System.Web.Extensions.dll')
if (Test-Path -LiteralPath $icon -PathType Leaf) { $opts+="/win32icon:$icon" }
& $compiler @opts /out:"$target\MORAI-Polish.exe" "$target\Preview.cs"
if ($LASTEXITCODE) {throw '编译失败'}
Get-FileHash -LiteralPath "$target\MORAI-Polish.exe" -Algorithm SHA256
