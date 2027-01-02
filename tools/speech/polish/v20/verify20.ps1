# 核对本目录的运行文件与实测结果，不装软件，不访问网络。
[CmdletBinding()]
param([string]$HomeDir=$PSScriptRoot)
$ErrorActionPreference='Stop'
$target=(Resolve-Path -LiteralPath $HomeDir).Path
$hashes=Get-Content -LiteralPath "$target\evaluation\deployment.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$n=0
foreach($record in $hashes.entries.PSObject.Properties){
    $path=[IO.Path]::GetFullPath((Join-Path $target $record.Name))
    if(!$path.StartsWith(($target+'\'),[StringComparison]::OrdinalIgnoreCase)){throw '路径异常'}
    if((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $record.Value){throw ('文件校验失败 '+$record.Name)}
    $n++
}
$model=Get-Content -LiteralPath "$target\model\generator.json" -Raw -Encoding UTF8|ConvertFrom-Json
$bytes=[long]0
foreach ($file in $model.sizes.PSObject.Properties){
    $length=(Get-Item -LiteralPath "$target\model\$($file.Name)").Length
    if($length -ne $file.Value){throw ('权重长度异常 '+$file.Name)}
    $bytes+=$length
}
if($model.version -ne '2.0' -or $model.variant -ne '1.9' -or $bytes -ne 244927404 -or $n -ne $hashes.files){throw '运行目录与实测版本不一致'}
$stats=Get-Content -LiteralPath "$target\evaluation\results.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if ($stats.voice.n -ne 6731 -or $stats.latency.p20.n -ne 176 -or $stats.gates.wrong -ne 0){throw '评测清单不完整'}
$notation=Get-Content -LiteralPath "$target\evaluation\notation20.json" -Raw -Encoding UTF8 | ConvertFrom-Json
if($notation.baseEngine -ne $stats.deployed.engine -or $notation.rules -ne $hashes.entries.'notation20.py' -or
   $notation.text.new.fingerprint -ne $stats.gates.new.after -or $notation.text.legacy.fingerprint -ne $stats.gates.legacy.after){
    throw '数字连写补丁的测试记录与安装内容不匹配'
}
Write-Output "MORAI-Polish 2.0 已核对 $n 个文件，参数文件共 $bytes 字节。"
