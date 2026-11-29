# Zips a built llama.cpp engine folder into a release asset and prints its SHA-256.
#   .\scripts\Package-Engine.ps1 -EngineDir C:\path\to\bin\llama.cpp -OutFile engine.zip
param(
    [Parameter(Mandatory)][string]$EngineDir,
    [string]$OutFile = (Join-Path $PWD 'super-ultra-engine-win-arm64.zip')
)
$ErrorActionPreference = 'Stop'
if (-not (Test-Path (Join-Path $EngineDir 'llama-server.exe'))) {
    Write-Host "llama-server.exe not found in $EngineDir" -ForegroundColor Red; exit 1
}
$names = @('llama-server.exe', 'llama-bench.exe', 'llama-perplexity.exe', 'llama-quantize.exe')
$files = @()
foreach ($n in $names) { $p = Join-Path $EngineDir $n; if (Test-Path $p) { $files += $p } }
$files += Get-ChildItem (Join-Path $EngineDir '*.dll') -File | ForEach-Object FullName
if (Test-Path $OutFile) { Remove-Item $OutFile -Force }
Compress-Archive -Path $files -DestinationPath $OutFile
$hash = (Get-FileHash $OutFile -Algorithm SHA256).Hash.ToLower()
Write-Host "Wrote $OutFile"
Write-Host "SHA-256: $hash"
Write-Host "Put this file on the release, set engineUrl to its download URL and engineSha256 to the hash above in app\brand.json."
