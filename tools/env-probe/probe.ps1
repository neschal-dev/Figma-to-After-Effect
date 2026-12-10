<#
  Read-only environment probe for the Task 1 checklist (step 0). Changes nothing.
  STATUS: written but NOT yet run on Windows by the author of this repo.
  Paste the output back when reporting results.
#>
$ErrorActionPreference = 'SilentlyContinue'
$aeRoot = 'C:\Program Files\Adobe\Adobe After Effects 2027'
$sf = Join-Path $aeRoot 'Support Files'
"=== OS ==="
(Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, OSArchitecture | Format-List | Out-String).Trim()
"PowerShell: $($PSVersionTable.PSVersion)"
"=== Node ==="
$node = Get-Command node -ErrorAction SilentlyContinue
if ($node) { "node: $(& node --version)  ($($node.Source))   (need >= 22.18)" } else { "node: NOT FOUND on PATH" }
"=== After Effects ==="
"Install folder exists: $(Test-Path $aeRoot)  ($aeRoot)"
$ae = Join-Path $sf 'AfterFX.exe'
if (Test-Path $ae) { "AfterFX.exe version: $((Get-Item $ae).VersionInfo.ProductVersion)" } else { "AfterFX.exe: not found under Support Files" }
$cef = Join-Path $sf 'CEPHtmlEngine\CEPHtmlEngine.exe'
if (Test-Path $cef) { "CEPHtmlEngine.exe version: $((Get-Item $cef).VersionInfo.ProductVersion)" } else { "CEPHtmlEngine.exe: not found at $cef" }
"CEP-related folders under Support Files:"
Get-ChildItem $sf -Directory -Filter '*CEP*' | ForEach-Object { "  $($_.Name)" }
"Creative Cloud Desktop folder present: $(Test-Path 'C:\Program Files (x86)\Adobe\Adobe Creative Cloud')"
"=== CEP debug registry ==="
foreach ($v in 10, 11, 12, 13) {
  $val = (Get-ItemProperty -Path "HKCU:\Software\Adobe\CSXS.$v" -Name PlayerDebugMode -ErrorAction SilentlyContinue).PlayerDebugMode
  "CSXS.$v PlayerDebugMode = $(if ($null -eq $val) { '(not set)' } else { $val })"
}
"=== CEP extensions folder ==="
$ext = Join-Path $env:APPDATA 'Adobe\CEP\extensions'
"Path: $ext  exists: $(Test-Path $ext)"
Get-ChildItem $ext -Force | ForEach-Object { "  $($_.Name)  [$($_.Attributes)]  target: $($_.Target)" }
"=== Recent CEP logs (names encode the CEP version) ==="
Get-ChildItem $env:TEMP -Filter 'CEP*-AEFT*.log' -Recurse -Depth 2 | Sort-Object LastWriteTime -Descending | Select-Object -First 5 | ForEach-Object { "  $($_.FullName)  $($_.LastWriteTime)" }
"=== Companion port 47821 ==="
try {
  $l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, 47821)
  $l.Start(); $l.Stop(); "127.0.0.1:47821 is free"
} catch { "127.0.0.1:47821 is IN USE or blocked: $($_.Exception.Message)" }
