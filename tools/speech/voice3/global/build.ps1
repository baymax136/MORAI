param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$folder=(Resolve-Path -LiteralPath $OutputDirectory).ProviderPath
$framework=Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc=Join-Path $framework 'csc.exe'
$src=Split-Path -Parent $PSScriptRoot
$icon=Join-Path $src '..\..\..\build\tray.ico'
$opts=@('/nologo','/platform:x64','/target:winexe','/codepage:65001','/utf8output','/optimize+',
    '/r:System.Web.Extensions.dll',"/r:$framework\WPF\PresentationFramework.dll",
    "/r:$framework\WPF\PresentationCore.dll","/r:$framework\WPF\WindowsBase.dll",
    "/r:$framework\WPF\UIAutomationClient.dll","/r:$framework\WPF\UIAutomationTypes.dll",
    "/r:$framework\System.Xaml.dll","/resource:$PSScriptRoot\Overlay.xaml,Overlay.xaml",
    "/win32manifest:$PSScriptRoot\input.manifest")
if(Test-Path -LiteralPath $icon -PathType Leaf){$opts+="/win32icon:$icon"}
$files=@("$src\Engine.cs","$src\Capture.cs","$PSScriptRoot\Target.cs","$PSScriptRoot\InputApp.cs","$PSScriptRoot\Shortcut.cs",
    "$PSScriptRoot\TextDelivery.cs","$PSScriptRoot\EngineHost.cs","$PSScriptRoot\Overlay.cs")
$output=Join-Path $folder 'MORAI-Input.exe'
& $csc @opts /out:$output @files
if($LASTEXITCODE){throw "Compiler exit $LASTEXITCODE"}
Get-FileHash -LiteralPath $output -Algorithm SHA256
