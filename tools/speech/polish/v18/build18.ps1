# Generate the optional Windows preview next to the portable model.
param([Parameter(Mandatory=$true)][string]$HomeDir)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $HomeDir).Path
if (!(Test-Path -LiteralPath "$target\model\judge18.py")) {throw '请先运行 export18.py'}
foreach ($part in 'Preview.cs','local.py','polish18.py','audio18.py','revision18.py','final18.py','delivery18.py','verify18.py','MORAI-Polish.cmd') {
    Copy-Item -LiteralPath "$PSScriptRoot\$part" -Destination $target
}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /out:"$target\MORAI-Polish.exe" "$target\Preview.cs"
if ($LASTEXITCODE) {throw '编译失败'}
$app=Start-Process -FilePath "$target\MORAI-Polish.exe" -WorkingDirectory $target -WindowStyle Hidden -ArgumentList @('--check','preview.png') -PassThru -Wait
if ($app.ExitCode -ne 0) {throw '试用窗口自检失败'}
