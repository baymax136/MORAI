param(
  [Parameter(Mandatory)][ValidateSet('Setup','Portable')][string]$Kind,
  [Parameter(Mandatory)][int]$ParentId,
  [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{64}$')][string]$Digest,
  [Parameter(Mandatory)][string]$PackagePath,
  [Parameter(Mandatory)][string]$Installed
)
$ErrorActionPreference = 'Stop'
$source = Get-Item -LiteralPath $PackagePath
$target = Get-Item -LiteralPath $Installed
if ($source.Name -ne "MORAI-Windows-x64-$Kind.exe" -or $target.Extension -ne '.exe' -or
    $target.LinkType -or $source.LinkType -or $target.FullName -eq $source.FullName) {
  throw 'Invalid update path'
}
$parent = Get-Process -Id $ParentId
$targetPath = $target.FullName
if ($Kind -eq 'Portable') {
  $stage = Join-Path $target.Directory.FullName ('.morai-' + [guid]::NewGuid().ToString('N') + '.tmp')
  $backup = $targetPath + '.' + $Digest + '.morai-previous'
  if (Test-Path -LiteralPath $backup) { throw 'Previous portable backup exists' }
  [System.IO.File]::Copy($source.FullName, $stage, $false)
}
try {
  $verify = if ($Kind -eq 'Portable') { $stage } else { $source.FullName }
  if ((Get-FileHash -LiteralPath $verify -Algorithm SHA256).Hash -ne $Digest) { throw 'Invalid digest' }
  Write-Output 'READY'
  if (-not $parent.WaitForExit(90000)) { throw 'Desktop is still busy' }
  if ($Kind -eq 'Setup') {
    $installer = Start-Process -FilePath $source.FullName -ArgumentList '/S','--updated','--force-run' -WindowStyle Hidden -PassThru -Wait
    if ($installer.ExitCode -ne 0) { throw 'Installer failed' }
  } else {
    # The portable launcher briefly holds its own file after Electron exits.
    for ($i = 0; $i -lt 120; $i++) {
      try { [System.IO.File]::Replace($stage, $targetPath, $backup); break }
      catch [System.IO.IOException] { Start-Sleep -Milliseconds 500 }
    }
    if (Test-Path -LiteralPath $stage) { throw 'Portable file is still in use' }
    Start-Process -FilePath $targetPath
  }
} catch {
  if ($parent.HasExited -and (Test-Path -LiteralPath $targetPath)) {
    Start-Process -FilePath $targetPath
  }
  throw
} finally {
  if ($stage -and (Test-Path -LiteralPath $stage)) { Remove-Item -LiteralPath $stage -Force }
}
