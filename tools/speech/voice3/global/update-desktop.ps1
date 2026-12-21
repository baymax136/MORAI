# Apply a hash-pinned, locally built resource patch. No network, subprocesses,
# registry changes, permission changes or access to pairing credentials.
param(
    [Parameter(Mandatory=$true)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$ManifestHash,
    [switch]$Check,
    [switch]$Undo
)
$ErrorActionPreference='Stop'
$base='C:\Program Files\MORAI\resources\app'
$allowed=@(
    'desktop/index.html','desktop/main.mjs','desktop/renderer.js','desktop/styles.css',
    'desktop/preload.cjs','desktop/voice-input.mjs','lib/voice3-engine.mjs','lib/voice3-bridge.mjs',
    'server.mjs','public/voice.js','public/app.js','public/configuration.js','public/app.css','public/phone-speech.js'
)
function Get-ContentDigest([byte[]]$Bytes){
    $sha=[System.Security.Cryptography.SHA256]::Create()
    try {return [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-','').ToLowerInvariant()}
    finally {$sha.Dispose()}
}
function Test-ResourceFile([string]$Name,[string]$Hash){
    if(!$Hash){return !(Test-Path -LiteralPath $Name)}
    if(!(Test-Path -LiteralPath $Name -PathType Leaf)){return $false}
    $item=Get-Item -LiteralPath $Name
    if($item.Length -gt 4MB -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)){return $false}
    return (Get-ContentDigest ([IO.File]::ReadAllBytes($Name))) -eq $Hash
}
$plan=@()
try {
    $raw=[IO.File]::ReadAllBytes((Join-Path $PSScriptRoot 'manifest.json'))
    if((Get-ContentDigest $raw) -ne $ManifestHash){throw 'Manifest changed'}
    $entries=([Text.Encoding]::UTF8.GetString($raw)|ConvertFrom-Json)
    if($entries.Count -ne $allowed.Count){throw 'Unexpected patch size'}
    foreach($dir in @('C:\Program Files\MORAI','C:\Program Files\MORAI\resources',$base,"$base\desktop","$base\public","$base\lib")){
        if((Get-Item -LiteralPath $dir).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Linked target'}
    }
    foreach($rel in $allowed) {
        $entry=@($entries|Where-Object {$_.file -ceq $rel})
        if($entry.Count -ne 1){throw "Missing entry $rel"}
        $from=$entry[0].old
        $to=$entry[0].new
        $folder='next'
        if($Undo){ $folder='previous'; $from=$entry[0].new; $to=$entry[0].old }
        $target=Join-Path $base $rel
        if(Test-ResourceFile $target $to){continue}
        if(!(Test-ResourceFile $target $from)){throw "Installed resource changed: $rel"}
        $backup=$null
        if($from){$backup=[IO.File]::ReadAllBytes($target)}
        $bytes=$null
        if($to) {
            $source=Join-Path "$PSScriptRoot\$folder" $rel
            if(!(Test-ResourceFile $source $to)){throw "Patch file changed: $rel"}
            $bytes=[IO.File]::ReadAllBytes($source)
            if((Get-ContentDigest $bytes) -ne $to){throw 'Source changed during preflight'}
        } elseif(!$Undo -or $rel -notin @('desktop/voice-input.mjs','lib/voice3-engine.mjs','lib/voice3-bridge.mjs')){
            throw 'Unexpected resource removal'
        }
        $plan+=[pscustomobject]@{path=$target;bytes=$bytes;original=$backup;old=$from;new=$to}
    }
} catch { [Console]::Error.WriteLine($_.Exception.Message);exit 21 }
if($Check){Write-Output ("Validated "+$plan.Count+" changes");exit 0}
if(!$plan.Count){exit 0}
$principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if(!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){exit 22}
$done=New-Object System.Collections.ArrayList
try {
    foreach($task in $plan) {
        if(!(Test-ResourceFile $task.path $task.old)){throw 'Unexpected concurrent update'}
        [void]$done.Add($task)
        if($task.new){[IO.File]::WriteAllBytes($task.path,$task.bytes)}
        else{[IO.File]::Delete($task.path)}
        if(!(Test-ResourceFile $task.path $task.new)){throw 'Verification failed'}
    }
} catch {
    $restored=$true
    foreach($task in $done) {
        try {
            if($task.old){[IO.File]::WriteAllBytes($task.path,$task.original)}
            else{[IO.File]::Delete($task.path)}
            if(!(Test-ResourceFile $task.path $task.old)){$restored=$false}
        } catch {$restored=$false}
    }
    if(!$restored){exit 24}
    exit 23
}
exit 0
