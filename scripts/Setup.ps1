# Checks this PC (Windows on Arm64, NVIDIA driver, Python, free disk) and writes
# config\settings.json from config\settings.example.json if none exists yet.
#   .\scripts\Setup.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$root = $settings.RepoRoot

Write-Host "Surface Ultra local AI - setup check"
$arch = $env:PROCESSOR_ARCHITECTURE
if (-not (Test-WindowsArm64)) {
    Write-Host "  Windows on Arm64: not detected (PROCESSOR_ARCHITECTURE=$arch). These recipes target Windows on Arm64." -ForegroundColor Yellow
} else {
    Write-Host "  Windows on Arm64: ok"
}

$smi = Get-Command nvidia-smi -ErrorAction SilentlyContinue
if ($smi) {
    $gpu = (Invoke-Native -DropErrors { & nvidia-smi --query-gpu=name,driver_version,memory.total --format=csv,noheader }) -join '; '
    Write-Host "  NVIDIA driver: ok ($gpu)"
} else {
    Write-Host "  NVIDIA driver: nvidia-smi not found. Install the current NVIDIA driver for this PC, then run this again." -ForegroundColor Yellow
}

$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { $python = Get-Command py -ErrorAction SilentlyContinue }
if ($python) {
    Write-Host "  Python: ok ($($python.Source))"
} else {
    Write-Host "  Python: not found. Install Python 3 (needed only for Add-Copilot-Provider.ps1), then run this again." -ForegroundColor Yellow
}

$driveRoot = [IO.Path]::GetPathRoot($settings.ModelsDir)
$drive = Get-PSDrive -Name $driveRoot.Substring(0, 1) -ErrorAction SilentlyContinue
if ($drive) {
    $freeGB = [math]::Round($drive.Free / 1GB, 1)
    Write-Host "  Free disk on $driveRoot $freeGB GB (each recipe needs roughly 25-40 GB for its model files)"
    if ($freeGB -lt 45) { Write-Host "  Low free space for model downloads." -ForegroundColor Yellow }
}

$settingsPath = Join-Path $root 'config\settings.json'
if (Test-Path $settingsPath) {
    Write-Host "  Settings: config\settings.json already exists, leaving it unchanged."
} else {
    $example = Join-Path $root 'config\settings.example.json'
    Copy-Item $example $settingsPath
    Write-Host "  Settings: wrote config\settings.json from the example."
}
Write-Host ""
Write-Host "Models folder : $($settings.ModelsDir)"
Write-Host "llama-server  : $($settings.LlamaServer)"
Write-Host "Router        : http://$($settings.ListenAddress):$($settings.RouterPort)/v1"
if (-not (Test-Path $settings.LlamaServer)) {
    Write-Host "llama-server is not in place yet. Build it with .\scripts\Build-LlamaCpp.ps1" -ForegroundColor Yellow
}
New-Item -ItemType Directory -Force $settings.ModelsDir, $settings.LogDir, $settings.ConfigDir | Out-Null
Write-Host "Next: .\scripts\Get-Model.ps1 -List, then .\scripts\Get-Model.ps1 -Recipe <id>"
