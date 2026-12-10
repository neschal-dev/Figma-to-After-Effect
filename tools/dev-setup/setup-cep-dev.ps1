<#
  Development setup for the CEP panel (current user only, no administrator rights needed).
  STATUS: written but NOT yet run on Windows by the author of this repo. Review before running.

  What it does:
    1. Sets PlayerDebugMode=1 under HKCU\Software\Adobe\CSXS.<n> for n = 10..13, so CEP loads unsigned panels.
       (Which CSXS version After Effects 2027 uses is confirmed in the verification checklist, step 0.)
    2. Creates a directory junction  %APPDATA%\Adobe\CEP\extensions\com.figmatoae.dev  ->  <repo>\dist\cep
       so rebuilding updates the panel in place. Junctions need no elevation, unlike symbolic links.
  Use -Remove to undo the junction (registry values are left in place).
#>
param([switch]$Remove)
$ErrorActionPreference = 'Stop'

$repo    = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$dist    = Join-Path $repo 'dist\cep'
$extRoot = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
$link    = Join-Path $extRoot 'com.figmatoae.dev'

function Remove-Junction($path) {
  if (Test-Path $path) { cmd /c rmdir "$path" | Out-Null }   # rmdir removes the junction only, never the target's contents
}

if ($Remove) {
  Remove-Junction $link
  Write-Host "Removed $link"
  return
}

if (-not (Test-Path (Join-Path $dist 'CSXS\manifest.xml'))) {
  throw "dist\cep not found. Run:  npm install  then  npm run build"
}

foreach ($v in 10, 11, 12, 13) {
  $key = "HKCU:\Software\Adobe\CSXS.$v"
  if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
  New-ItemProperty -Path $key -Name 'PlayerDebugMode' -Value '1' -PropertyType String -Force | Out-Null
  Write-Host "Set $key PlayerDebugMode=1"
}

New-Item -ItemType Directory -Force -Path $extRoot | Out-Null
Remove-Junction $link
New-Item -ItemType Junction -Path $link -Target $dist | Out-Null
Write-Host "Linked $link -> $dist"
Write-Host ""
Write-Host "Next: restart After Effects, then open Window > Extensions (Legacy) > Figma to AE (dev)."
