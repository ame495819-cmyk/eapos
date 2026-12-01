$ErrorActionPreference = 'Stop'

$dist = Join-Path $PSScriptRoot '..\dist'
$installer = Get-ChildItem -Path $dist -Filter 'EaPOS_Setup_*.exe' -File |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $installer) { throw 'Protected EaPOS installer was not produced.' }

$installDir = Join-Path $env:RUNNER_TEMP 'EaPOS-CI'
if (Test-Path $installDir) { Remove-Item $installDir -Recurse -Force }
$appDataRoots = @(
  (Join-Path $env:APPDATA 'eapos-windows'),
  (Join-Path $env:APPDATA 'EaPOS')
) | Select-Object -Unique
$sentinels = @()
foreach ($root in $appDataRoots) {
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  $sentinel = Join-Path $root 'ci-uninstall-preservation.txt'
  Set-Content -Path $sentinel -Value 'preserve-user-data' -Encoding UTF8
  $sentinels += $sentinel
}

function Install-EaPOS {
  $process = Start-Process -FilePath $installer.FullName -ArgumentList @('/S', "/D=$installDir") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "EaPOS installer failed with exit code $($process.ExitCode)." }
  $exe = Join-Path $installDir 'EaPOS.exe'
  if (-not (Test-Path $exe)) { throw 'EaPOS.exe is missing after silent installation.' }
}

Install-EaPOS
$resources = Join-Path $installDir 'resources'
$unpacked = Join-Path $resources 'app.asar.unpacked'
$nativeSqlite = Get-ChildItem -Path $unpacked -Recurse -Filter 'better_sqlite3.node' -File -Force -ErrorAction SilentlyContinue |
  Select-Object -First 1
if (-not $nativeSqlite) {
  Write-Host "Installer resources directory: $resources"
  if (Test-Path $resources) {
    Get-ChildItem -Path $resources -Force | Select-Object FullName,Attributes | Format-Table -AutoSize | Out-String | Write-Host
  }
  if (Test-Path $unpacked) {
    Write-Host "Files under app.asar.unpacked:"
    Get-ChildItem -Path $unpacked -Recurse -File -Force -ErrorAction SilentlyContinue |
      Select-Object -First 100 -ExpandProperty FullName | Write-Host
  } else {
    Write-Host "app.asar.unpacked directory is missing."
  }
  throw 'better-sqlite3 N-API binary was not found in the installed app.asar.unpacked tree.'
}

# Install the same version again to exercise the normal NSIS upgrade path.
Install-EaPOS

$uninstaller = Get-ChildItem -Path $installDir -Filter '*Uninstall*.exe' -File -ErrorAction SilentlyContinue |
  Select-Object -First 1
if (-not $uninstaller) { throw 'NSIS uninstaller executable was not found.' }
$remove = Start-Process -FilePath $uninstaller.FullName -ArgumentList @('/S') -Wait -PassThru
if ($remove.ExitCode -ne 0) { throw "EaPOS uninstaller failed with exit code $($remove.ExitCode)." }
if (Test-Path (Join-Path $installDir 'EaPOS.exe')) { throw 'EaPOS application files remain after uninstall.' }
foreach ($sentinel in $sentinels) {
  if (-not (Test-Path $sentinel)) { throw "Uninstall unexpectedly deleted user data: $sentinel" }
}

Write-Host 'PASS protected NSIS install, same-version upgrade, N-API unpacking, and uninstall preserves user data.'
