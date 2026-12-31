# Stops the Auto model started by Start-Auto-Model.ps1, using only the PID saved in config\auto-model.pid (and only
# after checking that PID really is this repo's scripts\auto_model.py). The model router keeps running.
#   .\scripts\Stop-Auto-Model.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$owned = Get-OwnedAutoModelProcess $settings
if (-not $owned) {
    Write-Host 'The Auto model is not running.'
    Remove-Item -LiteralPath $settings.AutoModelPid -ErrorAction SilentlyContinue
    exit 0
}
$id = [int]$owned.ProcessId
Stop-Process -Id $id -Force -ErrorAction SilentlyContinue
Wait-Process -Id $id -Timeout 15 -ErrorAction SilentlyContinue
if (Test-ProcessRunning $id) {
    # Started elevated, or Windows refused: keep the PID file so a later Stop (as administrator) can still find it.
    Write-Host "Could not stop the Auto model (PID $id). If it was started as administrator, run this from an administrator PowerShell." -ForegroundColor Red
    exit 1
}
Remove-Item -LiteralPath $settings.AutoModelPid -ErrorAction SilentlyContinue
Write-Host "Stopped the Auto model (PID $id)."
exit 0
