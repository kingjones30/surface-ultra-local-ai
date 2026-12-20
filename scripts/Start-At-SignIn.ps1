# Started at sign-in by the Startup-folder shortcut that Install-Startup.ps1 writes.
# The app hands scripts its engine, models folder and ports as SURFACE_ULTRA_* environment variables, but at sign-in
# the app is not running. So this first sets the values Install-Startup.ps1 saved in config\sign-in.json, then runs
# Start-Local-Models.ps1. Drivers and disks can still be starting right after sign-in, so it tries up to 4 times,
# 30 seconds apart, until the router answers /health. What happened is in logs\sign-in.log (the last sign-in) and
# logs\sign-in.json (the result the app shows on Home).
#   .\scripts\Start-At-SignIn.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $root 'logs'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$resultPath = Join-Path $logDir 'sign-in.json'
try { Start-Transcript -LiteralPath (Join-Path $logDir 'sign-in.log') -Force | Out-Null } catch { }

function Write-SignInResult([bool]$Ok, [string]$Detail) {
    $result = [ordered]@{ at = (Get-Date).ToUniversalTime().ToString('o'); ok = $Ok; detail = $Detail }
    [IO.File]::WriteAllText($resultPath, ($result | ConvertTo-Json), (New-Object Text.UTF8Encoding($false)))
}

$ok = $false
$detail = ''
try {
    Write-Host "Sign-in start $(Get-Date -Format s)"
    $saved = Join-Path $root 'config\sign-in.json'
    if (Test-Path -LiteralPath $saved) {
        $values = Get-Content -LiteralPath $saved -Raw -Encoding UTF8 | ConvertFrom-Json
        foreach ($name in 'ModelsDir', 'LlamaServer', 'RouterPort', 'ServicesDir', 'ServicesPort') {
            $value = [string]$values.$name
            if (-not [string]::IsNullOrWhiteSpace($value)) {
                [Environment]::SetEnvironmentVariable("SURFACE_ULTRA_$($name.ToUpperInvariant())", $value, 'Process')
            }
        }
    } else {
        Write-Host 'No config\sign-in.json: using config\settings.json and the defaults.'
    }
    . (Join-Path $PSScriptRoot 'common.ps1')
    $settings = Get-SurfaceUltraSettings
    Write-Host "Engine: $($settings.LlamaServer)"
    Write-Host "Models: $($settings.ModelsDir)"
    Write-Host "Router: $(Get-RouterBase $settings)"
    if (-not (Test-Path -LiteralPath $settings.LlamaServer)) {
        $detail = "The AI engine is not at $($settings.LlamaServer). Open Super Ultra and install it from AI engine."
    } else {
        for ($try = 1; $try -le 4 -and -not $ok; $try++) {
            try {
                & (Join-Path $PSScriptRoot 'Start-Local-Models.ps1')
            } catch {
                Write-Host "Start-Local-Models.ps1 stopped: $($_.Exception.Message)"
            }
            for ($wait = 0; $wait -lt 10 -and -not $ok; $wait++) {
                if (Test-RouterRunning $settings) { $ok = $true } else { Start-Sleep -Seconds 2 }
            }
            if (-not $ok -and $try -lt 4) {
                Write-Host "The router is not answering yet; trying again in 30 seconds ($try of 4)."
                Start-Sleep -Seconds 30
            }
        }
        $detail = if ($ok) { "The model router is running at $(Get-RouterBase $settings)." } else { "The model router did not start after 4 tries. See logs\sign-in.log and logs\local-models.log." }
    }
} catch {
    $detail = "The sign-in start stopped: $($_.Exception.Message)"
}
Write-Host $detail
Write-SignInResult $ok $detail
try { Stop-Transcript | Out-Null } catch { }
if (-not $ok) { exit 1 }
