# Starts the Auto model (scripts\auto_model.py): the extra model name super-ultra-auto, which picks an installed model
# for each chat. Start-Local-Models.ps1 runs this when the Auto model is on. See docs\auto-model.md.
#   .\scripts\Start-Auto-Model.ps1
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$base = Get-AutoModelBase $settings
$router = "http://127.0.0.1:$($settings.RouterPort)"
$script = Join-Path $PSScriptRoot 'auto_model.py'
$log = Join-Path $settings.LogDir 'auto-model.log'

$owned = Get-OwnedAutoModelProcess $settings
if ($owned) {
    $argv = @(Split-CommandLine ([string]$owned.CommandLine))
    if ((Test-AutoModelRunning $settings) -and $argv -contains $router -and $argv -contains "$($settings.AutoModelPort)") {
        Write-Host "The Auto model is already running at $base/v1."
        exit 0
    }
    & (Join-Path $PSScriptRoot 'Stop-Auto-Model.ps1') | Out-Host  # it does not answer, or a port in the settings changed
}
if (Test-TcpPortOpen '127.0.0.1' $settings.AutoModelPort) {
    Write-Host "Port $($settings.AutoModelPort) is used by another program, so the Auto model was not started. Set AutoModelPort in config\settings.json to a free port, then add Auto to Copilot again." -ForegroundColor Red
    exit 1
}
$python = Find-Python $script
if (-not $python) {
    Write-Host "Python not found (or it cannot read $PSScriptRoot), so the Auto model was not started. Install Python 3, then run this again." -ForegroundColor Red
    exit 1
}
New-Item -ItemType Directory -Force $settings.LogDir, $settings.ConfigDir | Out-Null
$arguments = Format-ProcessArgumentList @('-I', $script, '--router', $router, '--port', "$($settings.AutoModelPort)", '--root', $settings.RepoRoot)
$proc = Start-Process -FilePath $python -ArgumentList $arguments -RedirectStandardError $log -WindowStyle Hidden -PassThru
$null = $proc.Handle  # without an open handle, Windows PowerShell reports no ExitCode once the process ends
Set-Content -LiteralPath $settings.AutoModelPid -Value $proc.Id -Encoding ascii
$sw = [Diagnostics.Stopwatch]::StartNew()
while (-not $proc.HasExited -and $sw.Elapsed.TotalSeconds -lt 20) {
    if (Test-AutoModelRunning $settings) {
        Write-Host "The Auto model is ready: $base/v1 (PID $($proc.Id))." -ForegroundColor Green
        exit 0
    }
    Start-Sleep -Milliseconds 100
}
Write-Host "The Auto model did not start. Last log lines ($log):" -ForegroundColor Red
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 10 }
exit 1
