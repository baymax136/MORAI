# 用系统内置本地语音合成改口压力测试。仅在临时目录生成样本，绝不分发合成音频。
param([Parameter(Mandatory=$true)][string]$Work)
$ErrorActionPreference='Stop'
$folder=Join-Path (Resolve-Path -LiteralPath $Work).Path 'synthesis'
$jobs=Get-Content -LiteralPath "$folder\schedule.json" -Raw -Encoding utf8 | ConvertFrom-Json
Add-Type -AssemblyName System.Speech
$spec=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,
    [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
    [System.Speech.AudioFormat.AudioChannel]::Mono)
$speaker=[System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $available=$speaker.GetInstalledVoices() | Where-Object Enabled | ForEach-Object {$_.VoiceInfo.Name}
    $count=0
    foreach ($sample in $jobs) {
        if ($sample.id -notmatch '^voice(dev|test)-[0-9]{4}$' -or 
            $available -notcontains $sample.voice) { throw '缺少本地语音或测试项信息有误。' }
        $path=Join-Path $folder ($sample.id+'.wav')
        $speaker.SelectVoice($sample.voice)
        if ($speaker.Voice.Name -cne $sample.voice) { throw '实际音色不一致。' }
        $speaker.Rate=$sample.rate
        $speaker.SetOutputToWaveFile($path,$spec)
        try { $speaker.Speak([string]$sample.prompt) } finally { $speaker.SetOutputToNull() }
        $count++
        if ($count%32 -eq 0) { Write-Output "合成 $count" }
    }
    Write-Output "本地合成共 $count 条。"
} finally {
    $speaker.Dispose()
}
