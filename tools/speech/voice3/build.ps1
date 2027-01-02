param(
    [Parameter(Mandatory=$true)][string]$OutputDirectory,
    [switch]$QA
)
$ErrorActionPreference='Stop'
$folder=(Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
if($QA -and !$folder.StartsWith('D:\Temp\',[StringComparison]::OrdinalIgnoreCase)){
    throw 'QA outputs belong in D:\Temp'
}
$framework=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc=Join-Path $framework 'csc.exe'
$icon=Join-Path $PSScriptRoot '..\..\..\build\tray.ico'
$opts=@('/nologo','/platform:x64','/codepage:65001','/utf8output','/optimize+','/r:System.Web.Extensions.dll',
        "/r:$framework\WPF\PresentationFramework.dll","/r:$framework\WPF\PresentationCore.dll",
        "/r:$framework\WPF\WindowsBase.dll","/r:$framework\System.Xaml.dll","/resource:$PSScriptRoot\Window.xaml,Window.xaml")
if(Test-Path -LiteralPath $icon -PathType Leaf){$opts+="/win32icon:$icon"}
$files=@("$PSScriptRoot\App.cs","$PSScriptRoot\Engine.cs","$PSScriptRoot\Capture.cs")
if($QA){
    $opts+=@('/define:QA','/target:exe')
    $files+="$PSScriptRoot\qa\Desktop.cs"
    $output=Join-Path $folder 'VoiceQA.exe'
}else{
    $opts+='/target:winexe'
    $output=Join-Path $folder 'MORAI-Voice.exe'
}
& $csc @opts /out:$output @files
if($LASTEXITCODE){throw "Compiler exit $LASTEXITCODE"}
Get-FileHash -LiteralPath $output -Algorithm SHA256
