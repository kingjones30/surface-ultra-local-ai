# Optional: starts the model router at sign-in through a Startup-folder
# shortcut (hidden, no model loaded until one is asked for).
#   .\scripts\Install-Startup.ps1
#   .\scripts\Install-Startup.ps1 -Remove
param([switch]$Remove)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$startup = [Environment]::GetFolderPath('Startup')
$linkPath = Join-Path $startup 'Surface Ultra Local Models Router.lnk'

if ($Remove) {
    Remove-Item $linkPath -ErrorAction SilentlyContinue
    Write-Host "Removed $linkPath"
    return
}
if ($settings.ListenAddress -ne '127.0.0.1') {
    Write-Host "WARNING: settings ListenAddress is $($settings.ListenAddress), not 127.0.0.1. The startup shortcut starts the router with that address. 0.0.0.0 listens on every network interface. Prefer 127.0.0.1." -ForegroundColor Yellow
}
$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($linkPath)
$s.TargetPath = 'powershell.exe'
$startScript = Join-Path $PSScriptRoot 'Start-Local-Models.ps1'
$s.Arguments = Format-ProcessArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $startScript)
$s.WorkingDirectory = $settings.RepoRoot
$s.WindowStyle = 7
$s.Description = 'Start the local model router at sign-in'
$s.Save()
if (Test-Path $linkPath) { Write-Host "ok $linkPath" } else { Write-Host "FAILED $linkPath" -ForegroundColor Red; exit 1 }
