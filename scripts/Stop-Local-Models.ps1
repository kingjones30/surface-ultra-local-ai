# Stops the local model router started by Start-Local-Models.ps1, using only the
# PID saved in config\router.pid (and only after checking that PID really is
# this repo's llama-server router).
#   .\scripts\Stop-Local-Models.ps1
#   .\scripts\Stop-Local-Models.ps1 -Model minicpm-v-4.7-fast   (unload one model only)
param([string]$Model)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$base = Get-RouterBase $settings

if ($Model) {
    if (-not (Test-RouterRunning $settings)) { Write-Host "The local model router is not running."; exit 0 }
    $m = (Invoke-RestMethod "$base/models" -TimeoutSec 5).data | Where-Object { $_.id -eq $Model }
    if (-not $m -or $m.status.value -ne 'loaded') { Write-Host "$Model is not loaded in the router."; exit 0 }
    Invoke-RestMethod "$base/models/unload" -Method Post -ContentType 'application/json' -Body (@{ model = $Model } | ConvertTo-Json) | Out-Null
    Write-Host "Unloaded $Model from the router."
    exit 0
}

# Nothing is left for the Auto model to choose from. Start-Local-Models.ps1 starts it again.
if (Get-OwnedAutoModelProcess $settings) { & (Join-Path $PSScriptRoot 'Stop-Auto-Model.ps1') | Out-Host }

if (-not (Test-Path -LiteralPath $settings.PidPath)) {
    Write-Host "No saved router PID ($($settings.PidPath)), so nothing was stopped. The router is only stopped by its saved PID."
    exit 0
}
$routerPid = 0
if (-not [int]::TryParse(([string](Get-Content $settings.PidPath -TotalCount 1)).Trim(), [ref]$routerPid)) {
    Write-Host "The saved router PID is not a number, so nothing was stopped." -ForegroundColor Yellow
    exit 1
}
$procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$routerPid" -ErrorAction SilentlyContinue
if (-not $procInfo) {
    Write-Host "The router (saved PID $routerPid) is not running any more."
    Remove-Item -LiteralPath $settings.PidPath -ErrorAction SilentlyContinue
    exit 0
}
$ownsPreset = ($procInfo.Name -eq 'llama-server.exe') -and (Test-CommandOwnsPreset ([string]$procInfo.CommandLine) $settings.PresetPath)
if (-not $ownsPreset) {
    Write-Host "Saved PID $routerPid is not this repo's llama-server, so nothing was stopped. The stale PID file was removed."
    Remove-Item -LiteralPath $settings.PidPath -ErrorAction SilentlyContinue
    exit 0
}
# Model instances are child processes of the router: note them first, stop the
# router so it cannot start new ones, then stop the children.
$kids = @(Get-CimInstance Win32_Process -Filter "ParentProcessId=$routerPid" | Where-Object Name -eq 'llama-server.exe')
Stop-Process -Id $routerPid -Force -ErrorAction SilentlyContinue
foreach ($k in $kids) {
    Stop-Process -Id $k.ProcessId -Force -ErrorAction SilentlyContinue
    Wait-Process -Id $k.ProcessId -Timeout 30 -ErrorAction SilentlyContinue
}
Wait-Process -Id $routerPid -Timeout 30 -ErrorAction SilentlyContinue
if (Test-ProcessRunning $routerPid) {
    # Started elevated, or Windows refused: keep the PID file so a later Stop (as administrator) can still find it.
    Write-Host "Could not stop the local model router (PID $routerPid). If it was started as administrator, run this from an administrator PowerShell." -ForegroundColor Red
    exit 1
}
Remove-Item -LiteralPath $settings.PidPath -ErrorAction SilentlyContinue
Write-Host "Stopped the local model router (PID $routerPid) and $($kids.Count) loaded model(s)."
