# Optional: starts the model router at sign-in through a Startup-folder shortcut (hidden, no model loaded until one
# is asked for). The shortcut runs Start-At-SignIn.ps1, which first sets the engine, models folder and ports saved
# here in config\sign-in.json: the app passes those to scripts only while it is running, so a shortcut without them
# looked for the engine in the wrong folder and the router never started.
#   .\scripts\Install-Startup.ps1
#   .\scripts\Install-Startup.ps1 -Remove
# -LinkPath writes the shortcut somewhere else (tests); the default is the Startup folder.
param([switch]$Remove, [string]$LinkPath)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$startup = [Environment]::GetFolderPath('Startup')
$linkPath = if ($LinkPath) { $LinkPath } else { Join-Path $startup 'Super Ultra Model Router.lnk' }
# The shortcut's name up to 1.0.10; left behind it would start the router a second time at sign-in.
$oldLink = if ($LinkPath) { $null } else { Join-Path $startup 'Surface Ultra Local Models Router.lnk' }
$saved = Join-Path $settings.RepoRoot 'config\sign-in.json'

if ($Remove) {
    Remove-Item -LiteralPath $linkPath -ErrorAction SilentlyContinue
    if ($oldLink) { Remove-Item -LiteralPath $oldLink -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $saved -ErrorAction SilentlyContinue
    Write-Host "Removed $linkPath"
    return
}
if ($settings.ListenAddress -ne '127.0.0.1') {
    Write-Host "WARNING: settings ListenAddress is $($settings.ListenAddress), not 127.0.0.1. The startup shortcut starts the router with that address. 0.0.0.0 listens on every network interface. Prefer 127.0.0.1." -ForegroundColor Yellow
}
if (-not (Test-Path -LiteralPath $settings.LlamaServer)) {
    Write-Host "WARNING: the AI engine is not at $($settings.LlamaServer) yet. Install it from AI engine; the sign-in start needs it." -ForegroundColor Yellow
}

# The values the app passed to this script (or config\settings.json when run by hand), for Start-At-SignIn.ps1.
$values = [ordered]@{
    ModelsDir    = $settings.ModelsDir
    LlamaServer  = $settings.LlamaServer
    RouterPort   = $settings.RouterPort
    ServicesDir  = $settings.ServicesDir
    ServicesPort = $settings.ServicesPort
}
New-Item -ItemType Directory -Force -Path (Split-Path -Parent $saved) | Out-Null
[IO.File]::WriteAllText($saved, ($values | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))

$shell = New-Object -ComObject WScript.Shell
$s = $shell.CreateShortcut($linkPath)
$s.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$startScript = Join-Path $PSScriptRoot 'Start-At-SignIn.ps1'
$s.Arguments = Format-ProcessArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', $startScript)
$s.WorkingDirectory = $settings.RepoRoot
$s.WindowStyle = 7
$s.Description = 'Start the local model router at sign-in'
$s.Save()
if ($oldLink -and (Test-Path -LiteralPath $linkPath)) { Remove-Item -LiteralPath $oldLink -ErrorAction SilentlyContinue }
if (Test-Path -LiteralPath $linkPath) { Write-Host "ok $linkPath (engine $($settings.LlamaServer))" } else { Write-Host "FAILED $linkPath" -ForegroundColor Red; exit 1 }
