$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech

$language = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() |
    Where-Object { $_.Culture.Name -eq 'zh-CN' } | Select-Object -First 1
if ($null -eq $language) { exit 3 }

$audio = [IO.MemoryStream]::new()
$recognizer = [System.Speech.Recognition.SpeechRecognitionEngine]::new($language)
try {
    [Console]::OpenStandardInput().CopyTo($audio)
    $audio.Position = 0
    $recognizer.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
    $recognizer.InitialSilenceTimeout = [TimeSpan]::FromSeconds(8)
    $recognizer.SetInputToWaveStream($audio)
    $phrases = [Collections.Generic.List[string]]::new()
    while ($true) {
        try { $result = $recognizer.Recognize() }
        catch [System.InvalidOperationException] { break }
        if ($null -eq $result) { break }
        if ($result.Text -and $result.Confidence -ge 0.25) { $phrases.Add($result.Text) }
    }
    [Console]::Write(($phrases -join [char]0xff0c))
} finally {
    $recognizer.Dispose()
    $audio.Dispose()
}
