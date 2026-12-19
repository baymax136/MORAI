# Generate the optional Windows preview next to the portable model.
param([Parameter(Mandatory=$true)][string]$OutputDir)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $OutputDir).Path
if (!(Test-Path -LiteralPath "$target\model\text17.py")) {throw '请先运行 export_text.py'}
Copy-Item -LiteralPath "$PSScriptRoot\Preview.cs","$PSScriptRoot\local.py","$PSScriptRoot\..\MORAI-Polish.cmd" -Destination $target
foreach ($script in 'refined17.py','explicit_release.py','dialogue17.py','transfer17.py','release17.py','verify_release.py','polish_text.py') {
    $source=Join-Path $PSScriptRoot $script
    $dest=Join-Path $target $script
    if (!(Test-Path -LiteralPath $dest) -or (Get-FileHash $source).Hash -ne (Get-FileHash $dest).Hash) {
        Copy-Item -LiteralPath $source -Destination $target
    }
}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:winexe /optimize+ /codepage:65001 /r:System.Web.Extensions.dll /out:"$target\MORAI-Polish.exe" "$target\Preview.cs"
if ($LASTEXITCODE) {throw '编译失败'}
$app=Start-Process -FilePath "$target\MORAI-Polish.exe" -WorkingDirectory $target -WindowStyle Hidden -ArgumentList @('--check','preview.png') -PassThru -Wait
if ($app.ExitCode -ne 0) {throw '试用窗口自检失败'}

