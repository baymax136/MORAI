param(
    [string]$ModelRoot='D:\MORAI-Models',
    [switch]$Update,
    [switch]$SkipLargeFileCheck
)
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $ModelRoot).ProviderPath
$dest=Join-Path $root 'morai-voice-30'
if(Test-Path -LiteralPath $dest){
    $info=Get-Item -LiteralPath $dest
    if(!$Update -or !$info.PSIsContainer -or ($info.Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw 'Existing output directory. Use -Update only for an existing MORAI Voice 3.0 installation.'
    }
    $old=Get-Content -LiteralPath "$dest\version.json" -Encoding utf8 -Raw | ConvertFrom-Json
    if($old.name -ne 'MORAI Voice' -or $old.version -ne '3.0'){throw 'Unexpected installation'}
    if(Get-Process -Name MORAI-Voice -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$dest\MORAI-Voice.exe"}){
        throw 'Close MORAI Voice before updating'
    }
    if(Get-Process -Name MORAI-Input -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq "$dest\MORAI-Input.exe"}){
        throw 'Quit MORAI before updating Voice'
    }
    foreach($file in $old.files) {
        if($file.path -notmatch '^(asr/)?[A-Za-z0-9._-]+$'){throw 'Unexpected manifest path'}
        $p=Join-Path $dest $file.path
        if((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Link in $dest"}
        if((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ne $file.sha256){throw "Modified local file $p"}
    }
}
$dependencies=[ordered]@{
    'voice-models/Qwen3.5-9B-Q5_K_M.gguf'='dc2a39aef291f91a9116ad214058da0d86eb648743a124bd8c333787c4b9c91c'
    'sayit/Qwen3-ASR-1.7B-Q5_K_M.gguf'='034c557fe92ff8fcd9a9c041cbdaad347be0a86a58d3a348f63cf3f0180879d0'
    'sayit/silero_vad.onnx'='9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6'
    'sayit/runtime-2.2.1/target/release/transcribe.dll'='1d4f8d5a6142608823abd63fe027e3198eaba3521224082c569d5c58c1bb0720'
    'open-speech/runtime/python/python.exe'='b3f6f3c48c171e7851e9cd93c108d0aa527564734ddc780916fb0ccabda8d9fe'
    'open-speech/runtime/llama/llama-server.exe'='d7c47e998e5b1b79bfcfaad89d723fd08020f461a75b8bea92cacdc41ca26828'
}
foreach($key in $dependencies.Keys) {
    $p=Get-Item -LiteralPath (Join-Path $root $key)
    if($SkipLargeFileCheck -and $p.Extension -eq '.gguf'){continue}
    if((Get-FileHash -LiteralPath $p.FullName -Algorithm SHA256).Hash -ne $dependencies[$key]){
        throw "Check local model or runtime $key"
    }
}
if(!(Test-Path -LiteralPath "$root\morai-polish\runtime\onnxruntime\__init__.py" -PathType Leaf)){throw 'Missing ONNX Runtime'}
$assets=[ordered]@{
    'audio18.py'='a8f77f03d55068f6d9c31c157d9b72ffbb2c681297d9ddf8e0b8c1536535ef91'
    'native19.py'='e9251261d93c8d96ee6255bc5e22e176ed1afd5d27120178c4928e259bdb876c'
    'notation20.py'='96befaec099a3d5394304263c648e64863ee4b34e4a6151ee62d22ad6023913a'
    'readings.gz'='3406ce04c3e3843b2f2ed654df82af6b4ce9caf3eaf7bbb032dd7bcfb56f320d'
}
$files=[ordered]@{}
foreach($key in $assets.Keys){
    $base=if($key -eq 'notation20.py'){"$root\morai-polish-20"}else{"$root\morai-polish-20\model"}
    $p=Join-Path $base $key
    if((Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash -ne $assets[$key]){throw "Check dependency $p"}
    $files["asr/$key"]=$p
}
foreach($key in 'jieba.LICENSE','pypinyin.LICENSE'){ $files["asr/$key"]="$root\morai-polish-20\model\$key" }
foreach($f in Get-ChildItem -LiteralPath $PSScriptRoot -File -Filter '*.py'){ $files[$f.Name]=$f.FullName }
foreach($key in 'voice.cmd','README.md') { $files[$key]=Join-Path $PSScriptRoot $key }
foreach($p in $files.Values){if(!(Test-Path -LiteralPath $p -PathType Leaf)){throw "Missing $p"}}
foreach($p in @($dest,"$dest\asr")){
    if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Unexpected link $p"}
    [void][IO.Directory]::CreateDirectory($p)
}
foreach($key in $files.Keys){
    $p=Join-Path $dest $key
    if(Test-Path -LiteralPath $p){
        if($key -notin $old.files.path -or ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw "Unexpected file $p"}
    }
}
& "$PSScriptRoot\build.ps1" -OutputDirectory $dest
foreach($key in $files.Keys) {
    $p=Join-Path $dest $key
    if($key -eq 'voice.cmd'){
        [IO.File]::WriteAllText($p,([IO.File]::ReadAllText($files[$key]) -replace '\r?\n',([Environment]::NewLine)),[Text.Encoding]::ASCII)
    }else{
        Copy-Item -LiteralPath $files[$key] -Destination $p
    }
}
$manifest=@(foreach($name in (@($files.Keys)+@('MORAI-Voice.exe'))){
    $f=Get-Item -LiteralPath (Join-Path $dest $name)
    [ordered]@{path=$name;bytes=$f.Length;sha256=(Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLowerInvariant()}
})
$info=[ordered]@{name='MORAI Voice';version='3.0';revision='R4.6';files=$manifest;shared=$dependencies}
[IO.File]::WriteAllText("$dest\version.json",($info|ConvertTo-Json -Depth 5),[Text.UTF8Encoding]::new($false))
Write-Host "$dest\MORAI-Voice.exe"
& "$PSScriptRoot\global\install.ps1" -ModelRoot $root
