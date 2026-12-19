# Generate the optional Windows preview next to the portable model.
param([Parameter(Mandatory=$true)][string]$OutputDir)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $OutputDir).Path
if (!(Test-Path -LiteralPath "$target\model\seventeenth.py")) {throw '请先运行 freeze17.py'}
$node=(Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$worker=(Resolve-Path -LiteralPath "$PSScriptRoot\recording17.mjs").Path
@{node=$node;worker=$worker} | ConvertTo-Json | Set-Content -LiteralPath "$target\audio-local.json" -Encoding utf8
Copy-Item -LiteralPath "$PSScriptRoot\Preview.cs","$PSScriptRoot\local.py","$PSScriptRoot\revision17.py","$PSScriptRoot\..\MORAI-Polish.cmd" -Destination $target
Copy-Item -LiteralPath "$PSScriptRoot\revision17_first.py","$PSScriptRoot\revision17_second.py","$PSScriptRoot\recapture17.py" -Destination $target
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /out:"$target\MORAI-Polish.exe" "$target\Preview.cs"
if ($LASTEXITCODE) {throw '编译失败'}
$app=Start-Process -FilePath "$target\MORAI-Polish.exe" -WorkingDirectory $target -WindowStyle Hidden -ArgumentList @('--check','preview.png') -PassThru -Wait
if ($app.ExitCode -ne 0) {throw '试用窗口自检失败'}

