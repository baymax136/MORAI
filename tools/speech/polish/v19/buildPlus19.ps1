# 在已导出的 1.9 目录中编译本地窗口，离屏检查改动、还原和可选的 WAV 回听。
param(
    [Parameter(Mandatory=$true)][string]$HomeDir,
    [string]$ModelsDir,
    [string]$CheckWave
)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $HomeDir).Path
if (!(Test-Path -LiteralPath "$target\model\settle19.py") -or
    (Get-Content -Raw -LiteralPath "$target\model\generator.json" | ConvertFrom-Json).version -ne '1.9') {
    throw '请先导出 1.9 模型。'
}
if (!(Test-Path -LiteralPath "$target\model\fluent19.py") -or
    !(Select-String -LiteralPath "$target\Preview.cs" -SimpleMatch 'ReadableExample' -Quiet) -or
    !(Select-String -LiteralPath "$target\local.py" -SimpleMatch 'fluent19' -Quiet)) {
    throw '请先使用 compose19 导出带顺稿预览的交付目录。'
}
$compiler=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$icon=Join-Path $PSScriptRoot '..\..\..\..\build\tray.ico'
$opts=@('/nologo','/target:winexe','/optimize+','/codepage:65001','/r:System.Web.Extensions.dll')
if (Test-Path -LiteralPath $icon -PathType Leaf) { $opts+="/win32icon:$icon" }
& $compiler @opts /out:"$target\MORAI-Polish.exe" "$target\Preview.cs"
if ($LASTEXITCODE) { throw '窗口编译失败' }
$failure=Join-Path $target 'preview.png.log'
if (Test-Path -LiteralPath $failure -PathType Leaf) { Remove-Item -LiteralPath $failure }
$checks=@('--check','preview.png')
if ($ModelsDir -or $CheckWave) {
    if (!$ModelsDir) { $ModelsDir=Split-Path -Parent $target }
    $checks+='"'+(Resolve-Path -LiteralPath $ModelsDir).Path+'"'
    if ($CheckWave) { $checks+='"'+(Resolve-Path -LiteralPath $CheckWave).Path+'"' }
}
$app=Start-Process -FilePath "$target\MORAI-Polish.exe" -WorkingDirectory $target -WindowStyle Hidden -ArgumentList $checks -PassThru -Wait
if ($app.ExitCode -ne 0) {
    $reason='退出码 '+$app.ExitCode
    if (Test-Path -LiteralPath $failure -PathType Leaf) {
        $reason=Get-Content -LiteralPath $failure -Raw -Encoding UTF8
    }
    throw "本机试用窗口自检失败。$reason"
}
Write-Output ('1.9 本机窗口自检通过。'+$(if ($CheckWave) {'已验证 WAV 导入、切换预览、片段回听和过期绑定失效。'} else {''}))
