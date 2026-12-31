# Starts the local model router: one llama-server that serves every ready recipe
# and loads whichever model a request names, one model at a time. Writes
# config\local-models.ini from recipes\catalog.json, config\overrides.json, and your settings.
#   .\scripts\Start-Local-Models.ps1
#   .\scripts\Start-Local-Models.ps1 -Model minicpm-v-4.7-fast
#   .\scripts\Start-Local-Models.ps1 -PresetsOnly   # rewrite the presets; apply them only if the router already runs
param([string]$Model, [string]$ListenAddress, [switch]$PresetsOnly)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
# One start at a time (the sign-in shortcut and the app can both start the router): two at once each launched a
# llama-server, and the loser's PID replaced the winner's in the PID file. Released when the PID is written, and by
# Windows when this script exits.
$startLock = New-Object System.Threading.Mutex($false, 'Local\SuperUltra-Router-Start')
$haveLock = $false
try { $haveLock = $startLock.WaitOne(180000) } catch [System.Threading.AbandonedMutexException] { $haveLock = $true }
function Exit-StartLock { if ($script:haveLock) { $script:haveLock = $false; $startLock.ReleaseMutex() } }
if ($ListenAddress) { $settings.ListenAddress = $ListenAddress }
if ($settings.ListenAddress -ne '127.0.0.1') {
    Write-Host "WARNING: the router listen address is $($settings.ListenAddress), not 127.0.0.1. 0.0.0.0 listens on every network interface, so other machines can reach the router and ask it to load models. The default and the safe value is 127.0.0.1." -ForegroundColor Yellow
}
$catalog = Get-RecipeCatalog $settings
$base = Get-RouterBase $settings
$log = Join-Path $settings.LogDir 'local-models.log'

# --- Generate config\local-models.ini (only recipes whose files all exist) ---
# Recipes come from recipes\catalog.json plus config\custom-recipes.json.
# A custom recipe's files are absolute paths. config\overrides.json values replace the preset for the same key.
$ready = @(Write-LocalModelsIni $settings $catalog)
$modes = Get-ModelModes $settings
$alwaysIds = @($ready | Where-Object { $modes[$_] -eq 'always' })
$keep = Get-ReadyModels $settings
$modelsMax = Get-ModelsMax $modes $ready $keep
# The engine's own check, behind the one in scripts\auto_memory.py. It counts its models only, not other programs.
$marginMiB = 0
if ($keep.Mode -eq 'auto' -and (Test-EngineOption $settings '--models-memory-margin')) { $marginMiB = [int]($keep.LeaveGB * 1e9 / 1MB) }
if ($ready.Count -eq 0) {
    Write-Host "No recipe has all its files yet, so the presets file has no models. Download one first:" -ForegroundColor Yellow
    Write-Host "  .\scripts\Get-Model.ps1 -List"
}
else { Write-Host "Presets written for: $($ready -join ', ')" }

# --- Start the router, or reuse the one already running ---
$needStart = -not (Test-RouterRunning $settings)
if ($needStart -and $PresetsOnly) {
    Write-Host "The local model router is stopped. The presets file is written; it applies when the router starts."
    exit 0
}
$ownedRouter = $null
if (-not $needStart) { $ownedRouter = Get-OwnedRouterProcess $settings }
if ($ownedRouter) {
    # --models-max and --metrics are fixed when the router starts. A router this repo started with other values (the
    # model modes changed, or an older version started it) restarts, so an always-on model gets its own slot.
    $restartWhy = Get-RouterRestartReason ([string]$ownedRouter.CommandLine) $modelsMax $marginMiB
    if ($restartWhy) {
        Write-Host "Restarting the local model router: $restartWhy." -ForegroundColor Yellow
        & (Join-Path $PSScriptRoot 'Stop-Local-Models.ps1') | Out-Host
        $needStart = $true
    }
}
if (-not $needStart) {
    # The router reads the presets file when it starts, and again when GET /models?reload=1 asks it to. Ask, so a
    # model downloaded or changed since it started is listed now. The loaded model stays loaded unless its preset changed.
    $listed = @()
    $reloadError = $null
    try { $listed = @((Invoke-RestMethod "$base/models?reload=1" -TimeoutSec 60).data | ForEach-Object { [string]$_.id }) } catch { $reloadError = $_.Exception.Message }
    $missing = @($ready | Where-Object { $listed -notcontains $_ })
    if ($missing.Count -gt 0 -and $reloadError) {
        # The router did not answer the reload (busy loading a large model, or a 5xx), so its model list says nothing
        # about the presets. Restarting would cut off the user's chat or load in progress: leave it running, say so.
        Write-Host "The local model router at $base/v1 is running but did not answer the presets reload ($reloadError). It was left running; try again once its current load finishes." -ForegroundColor Yellow
        exit 0
    }
    if ($missing.Count -eq 0) {
        Write-Host "The local model router is already running at $base/v1. It reloaded the presets file."
        if (-not $ownedRouter -and $alwaysIds.Count) {
            Write-Host "This router was not started by these scripts, so it keeps its own limit on loaded models. Restart it from Super Ultra for always-on models to keep their own slots." -ForegroundColor Yellow
        }
    }
    else {
        # An engine without reload support: restart the router, but only one this repo started (Stop-Local-Models.ps1
        # checks the saved PID runs this repo's presets file). Never stop someone else's server.
        if ($ownedRouter) {
            Write-Host "The running router does not list $($missing -join ', ') after reloading, so it is being restarted." -ForegroundColor Yellow
            & (Join-Path $PSScriptRoot 'Stop-Local-Models.ps1') | Out-Host
            $needStart = $true
        }
        else {
            Write-Host "The router at $base/v1 was not started by these scripts and does not list $($missing -join ', '). Restart it so it reads $($settings.PresetPath), or stop it and run this script again." -ForegroundColor Yellow
            exit 1
        }
    }
}
if ($needStart) {
    # A router these scripts started that does not answer yet (a cold start that outlasted an earlier run's 60 s wait;
    # Start-At-SignIn retries) is waited for, never started twice: a second one fails on the busy port, and its PID
    # would replace the first one's in the PID file, so the first could no longer be stopped.
    $loading = Get-OwnedRouterProcess $settings
    if ($loading) {
        Write-Host "The local model router (PID $($loading.ProcessId)) is still starting; waiting for it ..."
        $sw = [Diagnostics.Stopwatch]::StartNew()
        while ($sw.Elapsed.TotalSeconds -lt 120 -and (Get-Process -Id $loading.ProcessId -ErrorAction SilentlyContinue) -and -not (Test-RouterRunning $settings)) {
            Start-Sleep -Seconds 1
        }
        if (Test-RouterRunning $settings) {
            try { $null = Invoke-RestMethod "$base/models?reload=1" -TimeoutSec 60 } catch {}
            Write-Host "Router ready: $base/v1 (PID $($loading.ProcessId))." -ForegroundColor Green
            $needStart = $false
        }
        elseif (Get-Process -Id $loading.ProcessId -ErrorAction SilentlyContinue) {
            Write-Host "The local model router (PID $($loading.ProcessId)) is running but does not answer at $base. Stop it from Super Ultra (or .\scripts\Stop-Local-Models.ps1), then start it again. Last log lines ($log):" -ForegroundColor Red
            if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 25 }
            exit 1
        }
    }
}
if ($needStart) {
    foreach ($f in $settings.LlamaServer, $settings.PresetPath) {
        if (-not (Test-Path -LiteralPath $f)) { Write-Host "Missing file: $f" -ForegroundColor Red; exit 1 }
    }
    # Another llama-server (started by hand or by another tool) holds GPU memory a router model needs. Tell the user;
    # never stop processes this script did not start.
    $others = @(Get-CimInstance Win32_Process -Filter "Name='llama-server.exe'")
    if ($others.Count) {
        Write-Host "Note: $($others.Count) other llama-server process(es) are running (PID $(($others | ForEach-Object ProcessId) -join ', ')). They use GPU memory the router's models may need; stop them yourself if a model fails to load." -ForegroundColor Yellow
    }
    # --cors-origins localhost: web pages open in a browser cannot call the router
    # (it can load models). Desktop apps call it directly, which CORS does not affect.
    # --no-cors-credentials: no cookies or auth headers cross origins (the router uses none).
    # --no-slots: /slots would show the text of every conversation in the router's slots; nothing here uses it.
    # --metrics: per-model token counters at /metrics?model=<id>, which the Dashboard reads. Counts only, no text.
    $routerArgs = @('--host', $settings.ListenAddress, '--port', "$($settings.RouterPort)", '--models-preset', $settings.PresetPath, '--models-max', "$modelsMax", '--cors-origins', 'localhost', '--no-cors-credentials', '--no-slots', '--metrics')
    if ($marginMiB) { $routerArgs += @('--models-memory-margin', "$marginMiB") }
    Write-Host "Starting the local model router on $($settings.ListenAddress):$($settings.RouterPort) ..."
    # One quoted string: Windows PowerShell 5.1 joins an array without quoting, so a path with spaces would split.
    $proc = Start-Process -FilePath $settings.LlamaServer -ArgumentList (Format-ProcessArgumentList $routerArgs) -RedirectStandardError $log -WindowStyle Hidden -PassThru
    $null = $proc.Handle  # without an open handle, Windows PowerShell reports no ExitCode once the process ends
    Set-Content -LiteralPath $settings.PidPath -Value $proc.Id -Encoding ascii
    Exit-StartLock
    $sw = [Diagnostics.Stopwatch]::StartNew(); $ok = $false
    while (-not $proc.HasExited -and $sw.Elapsed.TotalSeconds -lt 60) {
        try { if ((Invoke-RestMethod "$base/health" -TimeoutSec 2).status -eq 'ok') { $ok = $true; break } } catch {}
        Start-Sleep -Milliseconds 500
    }
    if (-not $ok) {
        # 0xC0E90002: Windows Smart App Control refused the unsigned engine before it printed anything.
        if ($proc.HasExited -and ($proc.ExitCode -band 0xFFFFFFFFL) -eq 0xC0E90002L) {
            Write-Host 'Windows Smart App Control is blocking the AI engine, so no model can load. Open Windows Security > App & browser control > Smart App Control, choose Off, then start the router again. Downloading the engine again does not help.' -ForegroundColor Red
            exit 1
        }
        Write-Host "The router did not start. Last log lines ($log):" -ForegroundColor Red
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 25 }
        exit 1
    }
    Write-Host "Router ready: $base/v1 (PID $($proc.Id)). Models:" -ForegroundColor Green
    (Invoke-RestMethod "$base/models").data | Where-Object { $_.id -notmatch '/' } | ForEach-Object { Write-Host "  $($_.id)" }
}

# The Auto model sits in front of this router. It is off until the user adds it to Copilot, and a problem with it must
# not look like a problem with the router.
if (Test-AutoModelNeeded $settings) {
    try { & (Join-Path $PSScriptRoot 'Start-Auto-Model.ps1') | Out-Host } catch { Write-Host "The Auto model did not start: $($_.Exception.Message)" -ForegroundColor Yellow }
}
elseif (Get-OwnedAutoModelProcess $settings) { & (Join-Path $PSScriptRoot 'Stop-Auto-Model.ps1') | Out-Host }

# Always-on models load now (a new router already started loading them: load-on-startup) and stay loaded:
# --models-max leaves them their own slots, and the engine never unloads a load-on-startup model to make room, so a
# swap load replaces the swap model. An engine without that rule (before engine revision 4) can still unload one.
# Before one loads, a model that needs more than the free dedicated GPU memory asks the AI services to unload their
# idle models (the GPU and NPU share one memory pool on this PC; the services' models reload on their next request).
# Free dedicated memory is the cautious reading: a model can also use shared memory, so this can ask a little early.
$budget = $null
if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }
foreach ($id in $alwaysIds) {
    $state = Get-LoadedModelState $settings $id
    if ($state -eq 'loaded') { continue }
    $recipe = $catalog.recipes | Where-Object { $_.id -eq $id } | Select-Object -First 1
    if ($recipe -and $budget) {
        $need = (Get-RecipeRunContext $settings $recipe (Get-PresetOverrides $settings) $budget).NeedGB
        $freeGB = $null
        try {
            $smi = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
            if (Test-Path -LiteralPath $smi) {
                $freeMiB = Invoke-Native { & $smi --query-gpu=memory.free --format=csv,noheader,nounits } -DropErrors | Select-Object -First 1
                $freeGB = ([double]$freeMiB) * 1048576 / 1e9
            }
        } catch { $freeGB = $null }
        if ($null -ne $need -and $null -ne $freeGB -and $need -gt $freeGB) {
            Write-Host "$id needs about $need GB and $freeGB GB of GPU memory is free, so the AI services are asked to unload their idle models first."
            if (Invoke-ServicesUnloadIdle $settings) { Start-Sleep -Milliseconds 500 }
        }
    }
    Write-Host "Loading always-on $id ..."
    try { Invoke-RestMethod "$base/models/load" -Method Post -ContentType 'application/json' -Body (@{ model = $id } | ConvertTo-Json) | Out-Null } catch {}
    $sw = [Diagnostics.Stopwatch]::StartNew()
    do {
        Start-Sleep 1
        $state = Get-LoadedModelState $settings $id
    } while (-not (Test-ModelLoadSettled $state) -and $sw.Elapsed.TotalSeconds -lt 300)
    if ($state -ne 'loaded') {
        Write-Host "Always-on $id did not load (state: $state). Last log lines ($log):" -ForegroundColor Yellow
        if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 10 }
    }
    else { Write-Host ("{0} loaded in {1:N0}s (always on)." -f $id, $sw.Elapsed.TotalSeconds) -ForegroundColor Green }
}

if ($Model) {
    $state = Get-LoadedModelState $settings $Model
    if (-not $state) { Write-Host "The router has no model named '$Model'. Check recipes\catalog.json." -ForegroundColor Red; exit 1 }
    if ($state -ne 'loaded') {
        Write-Host "Loading $Model $(if ($keep.Mode -eq 'auto') { '(other models stay while there is room)' } else { '(unloads any other model)' }) ..."
        $sw = [Diagnostics.Stopwatch]::StartNew()
        $nextNote = 15
        try { Invoke-RestMethod "$base/models/load" -Method Post -ContentType 'application/json' -Body (@{ model = $Model } | ConvertTo-Json) | Out-Null } catch {}
        do {
            Start-Sleep 1
            $state = Get-LoadedModelState $settings $Model
            if ($sw.Elapsed.TotalSeconds -ge $nextNote) { Write-Host ("Still loading $Model ({0:N0}s elapsed) ..." -f $sw.Elapsed.TotalSeconds); $nextNote += 15 }
        } while (-not (Test-ModelLoadSettled $state) -and $sw.Elapsed.TotalSeconds -lt 300)
        if ($state -ne 'loaded') {
            Write-Host "$Model did not load (state: $state). Last log lines ($log):" -ForegroundColor Red
            if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Tail 25 }
            exit 1
        }
        Write-Host ("{0} loaded in {1:N0}s." -f $Model, $sw.Elapsed.TotalSeconds) -ForegroundColor Green
    }
    else { Write-Host "$Model is already loaded." }
}
exit 0
