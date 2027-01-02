param([string]$ModelRoot='D:\MORAI-Models')
$ErrorActionPreference='Stop'
$root=(Resolve-Path -LiteralPath $ModelRoot).ProviderPath
$dest=Join-Path $root 'morai-voice-30'
$helper=Join-Path $dest 'MORAI-Input.exe'
$record=Join-Path $dest 'input-version.json'
if((Get-Item -LiteralPath $dest).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Unexpected link'}
$manifest=Get-Content -Raw -Encoding UTF8 -LiteralPath "$dest\version.json" | ConvertFrom-Json
if($manifest.name -ne 'MORAI Voice' -or $manifest.version -ne '3.0'){throw 'Install Voice 3.0 first'}
if(Get-Process -Name MORAI-Input -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $helper}){throw 'Quit MORAI before updating Voice'}
foreach($file in $manifest.files) {
    if($file.path -notmatch '^(asr/)?[A-Za-z0-9._-]+$'){throw 'Unexpected path in Voice manifest'}
    if((Get-FileHash -LiteralPath (Join-Path $dest $file.path)).Hash -ne $file.sha256){throw "Changed file: $($file.path)"}
}
foreach($p in @($helper,$record)) {
    if((Test-Path -LiteralPath $p) -and ((Get-Item -LiteralPath $p).Attributes -band [IO.FileAttributes]::ReparsePoint)){
        throw 'Unexpected link'
    }
}
if((Test-Path -LiteralPath $helper) -or (Test-Path -LiteralPath $record)) {
    $previous=Get-Content -Raw -LiteralPath $record -Encoding utf8|ConvertFrom-Json
    if($previous.name -ne 'MORAI-Input' -or $previous.sha256 -ne (Get-FileHash -LiteralPath $helper).Hash){
        throw 'Unexpected MORAI-Input program'
    }
}
$build=Join-Path 'D:\Temp' ('morai-voice3-build-'+[guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($build)
try {
    $compiled=& "$PSScriptRoot\build.ps1" -OutputDirectory $build
    $info=[ordered]@{name='MORAI-Input';version='3.0';sha256=$compiled.Hash.ToLowerInvariant()}
    Copy-Item -LiteralPath "$build\MORAI-Input.exe" -Destination $helper -Force
    if((Get-FileHash -LiteralPath $helper).Hash -ne $compiled.Hash){throw 'Copy failed'}
    [IO.File]::WriteAllText($record,($info|ConvertTo-Json),[Text.UTF8Encoding]::new($false))
    Get-Item -LiteralPath $helper |Select-Object FullName,Length
} finally {
    if((Resolve-Path -LiteralPath $build).ProviderPath -match '^D:\\Temp\\morai-voice3-build-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath "$build\MORAI-Input.exe" -Force -ErrorAction SilentlyContinue
        [IO.Directory]::Delete($build,$false)
    }
}
