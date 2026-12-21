param([Parameter(Mandatory=$true)][string]$Work, [switch]$Holdout, [switch]$Independent,
      [switch]$Corrections, [switch]$CorrectionVariants, [switch]$Dictation)
$ErrorActionPreference = 'Stop'
$Work = (Resolve-Path -LiteralPath $Work).ProviderPath
if(!$Work.StartsWith('D:\Temp\',[StringComparison]::OrdinalIgnoreCase)){ throw '请使用 D:\Temp 内的用例目录' }
$folder = Join-Path $Work 'synthetic'
[IO.Directory]::CreateDirectory($folder) | Out-Null
$list = if($Dictation) { 'dictation' }
        elseif($CorrectionVariants) { 'correction_variants' }
        elseif($Corrections) { 'corrections' }
        elseif($Independent) { 'independent' }
        elseif($Holdout) { 'holdout' }
        else { 'scenarios' }
$cases = Get-Content -LiteralPath "$PSScriptRoot\$list.json" -Raw -Encoding utf8 | ConvertFrom-Json
$category = New-Object -ComObject SAPI.SpObjectTokenCategory
$category.SetId('HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Speech_OneCore\Voices', $false)
$voices = $category.EnumerateTokens()
foreach($row in $cases) {
    $name=[string]$row.id
    if($name -notmatch '^[SHXPNTUV][0-9]{2}$'){throw '题号无效'}
    $voice = New-Object -ComObject SAPI.SpVoice
    $matchesVoice = @($voices | Where-Object {$_.Id -like ('*_'+$row.speaker+'M')})
    if($matchesVoice.Count -ne 1){throw "缺少语音 $($row.speaker)"}
    $voice.Voice = $matchesVoice[0]
    $voice.Rate = [int]$row.rate
    $stream = New-Object -ComObject SAPI.SpFileStream
    $stream.Format.Type = 18
    $file = Join-Path $folder "$name.wav"
    if(Test-Path -LiteralPath $file){throw "拒绝覆盖 $name"}
    $stream.Open($file,3,$false)
    try {
        $voice.AudioOutputStream = $stream
        [void]$voice.Speak($row.source,16)
    } finally { $stream.Close() }
    "$name $($voice.Voice.GetDescription()) $((Get-Item -LiteralPath $file).Length)"
}
