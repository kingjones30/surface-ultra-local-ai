# Stops the AI services started by Start-AI-Services.ps1, using only the PID saved in
# config\services.pid (and only after checking that PID really is this repo's services\server.py).
#   .\scripts\Stop-AI-Services.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings

if (-not (Test-Path -LiteralPath $settings.ServicesPidPath)) {
    Write-Host "No saved services PID ($($settings.ServicesPidPath)), so nothing was stopped. The services are only stopped by their saved PID."
    exit 0
}
$servicesPid = 0
if (-not [int]::TryParse((Get-Content $settings.ServicesPidPath -TotalCount 1).Trim(), [ref]$servicesPid)) {
    Write-Host "The saved services PID is not a number, so nothing was stopped." -ForegroundColor Yellow
    exit 1
}
$procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$servicesPid" -ErrorAction SilentlyContinue
if (-not $procInfo) {
    Write-Host "The AI services (saved PID $servicesPid) are not running any more."
    Remove-Item -LiteralPath $settings.ServicesPidPath -ErrorAction SilentlyContinue
    exit 0
}
$serverPy = [System.IO.Path]::GetFullPath((Join-Path $settings.RepoRoot 'services\server.py'))
$cmd = [string]$procInfo.CommandLine
$ours = ($procInfo.Name -match '^python') -and $cmd.ToLowerInvariant().Contains($serverPy.ToLowerInvariant())
if (-not $ours) {
    Write-Host "Saved PID $servicesPid is not this repo's services\server.py, so nothing was stopped. The stale PID file was removed."
    Remove-Item -LiteralPath $settings.ServicesPidPath -ErrorAction SilentlyContinue
    exit 0
}
Stop-Process -Id $servicesPid -Force -ErrorAction SilentlyContinue
Wait-Process -Id $servicesPid -Timeout 30 -ErrorAction SilentlyContinue
Remove-Item -LiteralPath $settings.ServicesPidPath -ErrorAction SilentlyContinue
Write-Host "Stopped the AI services (PID $servicesPid)."
