# Starts the local model router: one llama-server that serves every ready recipe
# and loads whichever model a request names, one model at a time. Writes
# config\local-models.ini from recipes\catalog.json plus your settings first.
#   .\scripts\Start-Local-Models.ps1
#   .\scripts\Start-Local-Models.ps1 -Model minicpm-v-4.7-fast
param([string]$Model, [string]$ListenAddress)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
if ($ListenAddress) { $settings.ListenAddress = $ListenAddress }
$catalog = Get-RecipeCatalog $settings
$base = Get-RouterBase $settings
$log = Join-Path $settings.LogDir 'local-models.log'

function ConvertTo-IniValue($Value) {
    if ($Value -is [bool]) { if ($Value) { 'true' } else { 'false' } }
    elseif ($Value -is [double]) {
        # Keep the catalog's decimal spelling (1.0 stays 1.0, as in the presets).
        if ($Value -eq [math]::Truncate($Value)) { $Value.ToString('F1', [Globalization.CultureInfo]::InvariantCulture) }
        else { $Value.ToString('G', [Globalization.CultureInfo]::InvariantCulture) }
    }
    else { [string]$Value }
}

# --- Generate config\local-models.ini (only recipes whose files all exist) ---
New-Item -ItemType Directory -Force $settings.ConfigDir, $settings.LogDir | Out-Null
$lines = @('version = 1', '', '[*]')
foreach ($prop in $catalog.defaults.PSObject.Properties) {
    $lines += "$($prop.Name) = $(ConvertTo-IniValue $prop.Value)"
}
$ready = @()
$roleKey = @{ model = 'model'; mmproj = 'mmproj'; draft = 'spec-draft-model' }
foreach ($recipe in $catalog.recipes) {
    if (-not (Test-RecipeFilesPresent $settings $recipe)) { continue }
    $ready += $recipe.id
    $lines += ''
    $lines += "[$($recipe.id)]"
    foreach ($file in $recipe.files) {
        $lines += "$($roleKey[$file.role]) = $(Get-RecipeFilePath $settings $file)"
    }
    foreach ($prop in $recipe.preset.PSObject.Properties) {
        $lines += "$($prop.Name) = $(ConvertTo-IniValue $prop.Value)"
    }
}
Set-Content -Path $settings.PresetPath -Value $lines -Encoding ascii
if ($ready.Count -eq 0) {
    Write-Host "No recipe has all its files yet, so the presets file has no models. Download one first:" -ForegroundColor Yellow
    Write-Host "  .\scripts\Get-Model.ps1 -List"
}
else { Write-Host "Presets written for: $($ready -join ', ')" }

# --- Start the router, or reuse the one already running ---
if (Test-RouterRunning $settings) {
    Write-Host "The local model router is already running at $base/v1."
}
else {
    foreach ($f in $settings.LlamaServer, $settings.PresetPath) {
        if (-not (Test-Path $f)) { Write-Host "Missing file: $f" -ForegroundColor Red; exit 1 }
    }
    # Another llama-server (started by hand or by another tool) holds GPU memory a router model needs. Tell the user;
    # never stop processes this script did not start.
    $others = @(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'")
    if ($others.Count) {
        Write-Host "Note: $($others.Count) other llama-server process(es) are running (PID $(($others | ForEach-Object ProcessId) -join ', ')). They use GPU memory the router's models may need; stop them yourself if a model fails to load." -ForegroundColor Yellow
    }
    # --cors-origins localhost: web pages open in a browser cannot call the router
    # (it can load models). Desktop apps call it directly, which CORS does not affect.
    $routerArgs = @('--host', $settings.ListenAddress, '--port', "$($settings.RouterPort)", '--models-preset', $settings.PresetPath, '--models-max', '1', '--cors-origins', 'localhost')
    Write-Host "Starting the local model router on $($settings.ListenAddress):$($settings.RouterPort) ..."
    $proc = Start-Process -FilePath $settings.LlamaServer -ArgumentList $routerArgs -RedirectStandardError $log -WindowStyle Hidden -PassThru
    Set-Content -Path $settings.PidPath -Value $proc.Id -Encoding ascii
    $sw = [Diagnostics.Stopwatch]::StartNew(); $ok = $false
    while (-not $proc.HasExited -and $sw.Elapsed.TotalSeconds -lt 60) {
        try { if ((Invoke-RestMethod "$base/health" -TimeoutSec 2).status -eq 'ok') { $ok = $true; break } } catch {}
        Start-Sleep -Milliseconds 500
    }
    if (-not $ok) {
        Write-Host "The router did not start. Last log lines ($log):" -ForegroundColor Red
        if (Test-Path $log) { Get-Content $log -Tail 25 }
        exit 1
    }
    Write-Host "Router ready: $base/v1 (PID $($proc.Id)). Models:" -ForegroundColor Green
    (Invoke-RestMethod "$base/models").data | Where-Object { $_.id -notmatch '/' } | ForEach-Object { Write-Host "  $($_.id)" }
}

if ($Model) {
    $state = Get-LoadedModelState $settings $Model
    if (-not $state) { Write-Host "The router has no model named '$Model'. Check recipes\catalog.json." -ForegroundColor Red; exit 1 }
    if ($state -ne 'loaded') {
        Write-Host "Loading $Model (unloads any other model) ..."
        $sw = [Diagnostics.Stopwatch]::StartNew()
        try { Invoke-RestMethod "$base/models/load" -Method Post -ContentType 'application/json' -Body (@{ model = $Model } | ConvertTo-Json) | Out-Null } catch {}
        do { Start-Sleep 1; $state = Get-LoadedModelState $settings $Model } while ($state -notin 'loaded', 'unloaded', 'failed' -and $sw.Elapsed.TotalSeconds -lt 300)
        if ($state -ne 'loaded') {
            Write-Host "$Model did not load (state: $state). Last log lines ($log):" -ForegroundColor Red
            if (Test-Path $log) { Get-Content $log -Tail 25 }
            exit 1
        }
        Write-Host ("{0} loaded in {1:N0}s." -f $Model, $sw.Elapsed.TotalSeconds) -ForegroundColor Green
    }
    else { Write-Host "$Model is already loaded." }
}
exit 0
