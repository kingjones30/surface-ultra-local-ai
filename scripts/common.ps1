# Shared helpers for the Super Ultra scripts: load settings (with
# SURFACE_ULTRA_<NAME> environment overrides), resolve paths, read the recipe
# catalog and check the model router. Dot-sourced by the other scripts.
#   . .\scripts\common.ps1; $s = Get-SurfaceUltraSettings
$ErrorActionPreference = 'Stop'

# Windows PowerShell 5.1 (which the app and the sign-in shortcut run) turns any stderr line of a native command into a
# terminating error under 'Stop' once stderr is redirected (2>&1, 2>$null). Run native commands whose stderr is
# captured through this, so a warning does not abort the script and success is judged by $LASTEXITCODE, as in
# PowerShell 7. -DropErrors discards stderr; otherwise stderr lines come back as plain strings with the output.
function Invoke-Native([scriptblock]$Command, [switch]$DropErrors) {
    $eap = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try {
        if ($DropErrors) { & $Command 2>$null } else { & $Command 2>&1 | ForEach-Object { "$_" } }
    } finally { $ErrorActionPreference = $eap }
}

function Get-RepoRoot {
    # scripts\common.ps1 lives one level below the repo root.
    Split-Path $PSScriptRoot -Parent
}

function ConvertTo-AbsolutePath([string]$Path, [string]$Base) {
    $expanded = [Environment]::ExpandEnvironmentVariables($Path)
    if ([IO.Path]::IsPathRooted($expanded)) { return $expanded }
    Join-Path $Base $expanded
}

# True when a decoded catalog has the shape the app and the scripts need: recipes with ids, each with files
# that name a download size and a SHA-256. A live copy from disk that fails this is ignored in favour of the
# bundled list, instead of failing later steps with a cryptic error.
function Test-CatalogShape($Catalog) {
    if ($null -eq $Catalog) { return $false }
    $recipes = @($Catalog.recipes)
    if ($recipes.Count -eq 0) { return $false }
    foreach ($r in $recipes) {
        if ([string]::IsNullOrWhiteSpace([string]$r.id)) { return $false }
        $files = @($r.files)
        if ($files.Count -eq 0) { return $false }
        foreach ($f in $files) {
            if ([string]::IsNullOrWhiteSpace([string]$f.saveAs)) { return $false }
            if ([string]::IsNullOrWhiteSpace([string]$f.sha256)) { return $false }
            $size = 0
            if (-not [int64]::TryParse([string]$f.size, [ref]$size) -or $size -le 0) { return $false }
        }
    }
    return $true
}

# True on Windows on Arm64, including from a 32-bit PowerShell running on an Arm64 PC (PROCESSOR_ARCHITEW6432).
function Test-WindowsArm64 {
    return ("$env:PROCESSOR_ARCHITECTURE $env:PROCESSOR_ARCHITEW6432" -match 'ARM64')
}

# The recipe list to use: config\live-catalog.json when the app has saved one (a newer catalog fetched from the
# project's main branch, so a recipe whose files were moved is fixed without reinstalling), else recipes\catalog.json.
# The app writes the live copy only after checking its shape and that it is newer than the bundled one.
function Get-CatalogPath([string]$Root) {
    $live = Join-Path $Root 'config\live-catalog.json'
    if (Test-Path -LiteralPath $live) {
        try {
            $doc = Get-Content -LiteralPath $live -Raw -Encoding UTF8 | ConvertFrom-Json
            if (Test-CatalogShape $doc) { return $live }
            Write-Warning "config\live-catalog.json is not a valid recipe list, so recipes\catalog.json is used."
        } catch { Write-Warning "config\live-catalog.json could not be read, so recipes\catalog.json is used. $($_.Exception.Message)" }
    }
    Join-Path $Root 'recipes\catalog.json'
}

function Get-SurfaceUltraSettings {
    $root = Get-RepoRoot
    $defaults = [ordered]@{
        ModelsDir     = '%USERPROFILE%\models\surface-ultra'
        LlamaServer   = 'bin\llama.cpp\llama-server.exe'
        RouterPort    = 9930
        ListenAddress = '127.0.0.1'
        HfCacheDir    = ''
        ServicesDir   = '%USERPROFILE%\models\surface-ultra\services'
        ServicesPort  = 9940
        AutoModelPort = 9932
        # Auto-fit: size each model's context to this PC's GPU memory (see Get-RecipeFit). GpuMemoryGB set to a number
        # replaces the measured GPU memory (dedicated + shared) when the measurement is wrong for a PC.
        AutoFit       = 'true'
        GpuMemoryGB   = ''
    }
    $values = @{}
    foreach ($k in $defaults.Keys) { $values[$k] = $defaults[$k] }

    foreach ($name in 'settings.example.json', 'settings.json') {
        $file = Join-Path $root "config\$name"
        if (Test-Path -LiteralPath $file) {
            $json = Get-Content -LiteralPath $file -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($prop in $json.PSObject.Properties) {
                if ($defaults.Contains($prop.Name)) { $values[$prop.Name] = $prop.Value }
            }
        }
    }
    foreach ($k in @($values.Keys)) {
        $envName = "SURFACE_ULTRA_$($k.ToUpperInvariant())"
        $envValue = [Environment]::GetEnvironmentVariable($envName)
        if (-not [string]::IsNullOrWhiteSpace($envValue)) { $values[$k] = $envValue }
    }

    $routerPort = 0
    if (-not [int]::TryParse([string]$values.RouterPort, [ref]$routerPort) -or $routerPort -lt 1 -or $routerPort -gt 65535) {
        Write-Warning "RouterPort '$($values.RouterPort)' is not a port from 1 to 65535, so 9930 is used."
        $routerPort = 9930
    }
    $servicesPort = 0
    if (-not [int]::TryParse([string]$values.ServicesPort, [ref]$servicesPort) -or $servicesPort -lt 1 -or $servicesPort -gt 65535) {
        Write-Warning "ServicesPort '$($values.ServicesPort)' is not a port from 1 to 65535, so 9940 is used."
        $servicesPort = 9940
    }
    $autoModelPort = 0
    if (-not [int]::TryParse([string]$values.AutoModelPort, [ref]$autoModelPort) -or $autoModelPort -lt 1 -or $autoModelPort -gt 65535) {
        Write-Warning "AutoModelPort '$($values.AutoModelPort)' is not a port from 1 to 65535, so 9932 is used."
        $autoModelPort = 9932
    }
    $listenAddress = [string]$values.ListenAddress
    if ([string]::IsNullOrWhiteSpace($listenAddress)) {
        Write-Warning "ListenAddress is not set, so 127.0.0.1 is used."
        $listenAddress = '127.0.0.1'
    }
    $modelsDir = ConvertTo-AbsolutePath ([string]$values.ModelsDir) $root
    $server = ConvertTo-AbsolutePath ([string]$values.LlamaServer) $root
    $hfCache = $null
    if (-not [string]::IsNullOrWhiteSpace([string]$values.HfCacheDir)) {
        $hfCache = ConvertTo-AbsolutePath ([string]$values.HfCacheDir) $root
    }
    $servicesDir = ConvertTo-AbsolutePath ([string]$values.ServicesDir) $root
    [pscustomobject]@{
        RepoRoot        = $root
        ModelsDir       = $modelsDir
        LlamaServer     = $server
        RouterPort      = $routerPort
        ListenAddress   = $listenAddress
        HfCacheDir      = $hfCache
        ServicesDir     = $servicesDir
        ServicesPort    = $servicesPort
        AutoModelPort   = $autoModelPort
        AutoFit         = ([string]$values.AutoFit -ne 'false')
        GpuMemoryGB     = [string]$values.GpuMemoryGB
        ServicesPidPath = (Join-Path $root 'config\services.pid')
        ServicesPython  = (Join-Path $root 'services\.venv\Scripts\python.exe')
        TensorRtDir     = (Join-Path $root 'bin\tensorrt')
        CudlaDll        = (Join-Path $root 'bin\cudla\bin\arm64\cudla.dll')
        ConfigDir       = (Join-Path $root 'config')
        CatalogPath     = (Get-CatalogPath $root)
        PresetPath      = (Join-Path $root 'config\local-models.ini')
        PidPath         = (Join-Path $root 'config\router.pid')
        AutoModelPath   = (Join-Path $root 'config\auto-model.json')
        AutoModelPid    = (Join-Path $root 'config\auto-model.pid')
        LogDir          = (Join-Path $root 'logs')
    }
}

function Get-RouterBase($Settings) {
    $listenHost = $Settings.ListenAddress
    if ($listenHost -eq '0.0.0.0') { $listenHost = '127.0.0.1' }
    "http://${listenHost}:$($Settings.RouterPort)"
}

function Get-CustomRecipesPath($Settings) {
    Join-Path $Settings.ConfigDir 'custom-recipes.json'
}

# config\custom-recipes.json is missing until someone imports a model. A bad file is skipped so the built-in catalog still loads.
function Get-CustomRecipes($Settings) {
    $path = Get-CustomRecipesPath $Settings
    if (-not (Test-Path -LiteralPath $path)) { return @() }
    try {
        $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) { return @() }
        if ($raw.Length -gt 0 -and [int]$raw[0] -eq 0xFEFF) { $raw = $raw.Substring(1) }
        $doc = $raw | ConvertFrom-Json
        if ($null -eq $doc -or $null -eq $doc.recipes) { return @() }
        return @($doc.recipes)
    } catch {
        Write-Warning "Custom recipes were skipped because config\custom-recipes.json could not be read. $($_.Exception.Message)"
        return @()
    }
}

function Get-RecipeCatalog($Settings) {
    if (-not (Test-Path -LiteralPath $Settings.CatalogPath)) { throw "Catalog not found: $($Settings.CatalogPath)" }
    $catalog = Get-Content -LiteralPath $Settings.CatalogPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $known = @{}
    foreach ($r in @($catalog.recipes)) { if ($r.id) { $known[[string]$r.id] = $true } }
    $extra = @()
    foreach ($r in @(Get-CustomRecipes $Settings)) {
        if ($r.id -and -not $known.ContainsKey([string]$r.id)) {
            $extra += $r
            $known[[string]$r.id] = $true
        }
    }
    if ($extra.Count -gt 0) {
        $merged = @()
        foreach ($r in @($catalog.recipes)) { $merged += $r }
        foreach ($r in $extra) { $merged += $r }
        $catalog | Add-Member -NotePropertyName recipes -NotePropertyValue $merged -Force
    }
    $catalog
}

function Get-RecipeFilePath($Settings, $File) {
    $abs = ''
    if ($File.PSObject.Properties.Name -contains 'absolutePath') { $abs = [string]$File.absolutePath }
    if (-not [string]::IsNullOrWhiteSpace($abs)) {
        # An imported model may live outside the models folder. It may not be a relative path,
        # and it may not contain '..', so a recipe cannot climb out of a folder it named.
        if (-not (Test-AbsoluteModelPath $abs)) { return $null }
        return (ConvertTo-AbsolutePath $abs $Settings.RepoRoot)
    }
    $name = [string]$File.saveAs
    if (-not (Test-SaveAsName $name)) { return $null }
    $dest = Join-Path $Settings.ModelsDir $name
    if (-not (Test-PathUnderRoot $dest $Settings.ModelsDir)) { return $null }
    return $dest
}

function Test-RecipeFilesPresent($Settings, $Recipe) {
    if (-not (Test-RecipeId ([string]$Recipe.id))) { return $false }
    $files = @($Recipe.files)
    if ($files.Count -eq 0) { return $false }
    foreach ($f in $files) {
        $path = Get-RecipeFilePath $Settings $f
        if (-not $path) { return $false }
        try {
            $full = ConvertTo-ExtendedPath $path
            if (-not (Test-Path -LiteralPath $full)) { return $false }
            # A file with a known size must match it: a partial copy or a replaced file is not ready.
            if ($f.size -and ([int64]$f.size) -gt 0 -and ([int64](Get-Item -LiteralPath $full).Length) -ne ([int64]$f.size)) { return $false }
        } catch { return $false }
    }
    return $true
}

function Format-PresetPath([string]$Path) {
    # A new line in a path would start a new ini key, which is how a recipe would add a router flag.
    if ([string]::IsNullOrEmpty($Path) -or $Path -match '[\r\n\x00]') { return $null }
    if ($Path -match '[\s#;"&|`$]') { return '"' + ($Path.Replace('"', '\"')) + '"' }
    return $Path
}

# One argv element, quoted the way CommandLineToArgvW reads it. A single string of these
# is what Start-Process and ProcessStartInfo must receive on Windows PowerShell 5.1.
function Format-WindowsArg([string]$Arg) {
    if ($null -eq $Arg -or $Arg.Length -eq 0) { return '""' }
    $needsQuote = $false
    foreach ($ch in $Arg.ToCharArray()) {
        if ($ch -eq ' ' -or $ch -eq '"' -or $ch -eq "`t" -or $ch -eq "`n" -or $ch -eq "`v" -or $ch -eq "`f" -or $ch -eq '&' -or $ch -eq ';' -or $ch -eq '|' -or $ch -eq '`' -or $ch -eq '$') {
            $needsQuote = $true
            break
        }
    }
    if (-not $needsQuote) { return $Arg }
    $out = '"'
    $slashes = 0
    foreach ($ch in $Arg.ToCharArray()) {
        if ($ch -eq '\') { $slashes++; continue }
        if ($ch -eq '"') {
            $out += ('\' * (($slashes * 2) + 1))
            $out += '"'
            $slashes = 0
            continue
        }
        if ($slashes -gt 0) { $out += ('\' * $slashes); $slashes = 0 }
        $out += $ch
    }
    if ($slashes -gt 0) { $out += ('\' * ($slashes * 2)) }
    $out += '"'
    return $out
}

function Format-ProcessArgumentList {
    param([string[]]$ArgumentList)
    return (($ArgumentList | ForEach-Object { Format-WindowsArg $_ }) -join ' ')
}

# Paths longer than MAX_PATH need the \\?\ prefix for Windows PowerShell 5.1.
function ConvertTo-ExtendedPath([string]$Path) {
    $full = [System.IO.Path]::GetFullPath($Path)
    if ($full.StartsWith('\\?\')) { return $full }
    if ($full.Length -lt 240) { return $full }
    if ($full.StartsWith('\\')) { return ('\\?\UNC\' + $full.Substring(2)) }
    return ('\\?\' + $full)
}

function Test-ModelLoadSettled([string]$State) {
    return ($State -eq 'loaded' -or $State -eq 'failed')
}

# The arguments of a Windows command line. A path cannot contain a double quote, so quotes only group.
function Split-CommandLine([string]$CommandLine) {
    if ([string]::IsNullOrEmpty($CommandLine)) { return @() }
    return @([regex]::Matches($CommandLine, '(?:"[^"]*"|[^\s"]+)+') | ForEach-Object { $_.Value.Replace('"', '') })
}

# True when the argument names the same file as $Path. Both sides go through GetFullPath, which in Windows
# PowerShell also spells out 8.3 short names (C:\Users\RUNNER~1), so a short and a long spelling of one file
# match. Only an absolute argument counts: a relative one depends on the other process's working folder.
function Test-SamePath([string]$Argument, [string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Argument) -or [string]::IsNullOrWhiteSpace($Path)) { return $false }
    if ($Argument -notmatch '^(?:[A-Za-z]:[\\/]|\\\\)') { return $false }
    try {
        return [string]::Equals([System.IO.Path]::GetFullPath($Argument), [System.IO.Path]::GetFullPath($Path), [System.StringComparison]::OrdinalIgnoreCase)
    } catch {
        return $false
    }
}

# True only when the --models-preset argument itself is this preset file, never when the path merely appears
# somewhere in the command line.
function Test-CommandOwnsPreset([string]$CommandLine, [string]$PresetPath) {
    if ([string]::IsNullOrWhiteSpace($CommandLine) -or [string]::IsNullOrWhiteSpace($PresetPath)) { return $false }
    $argv = @(Split-CommandLine $CommandLine)
    for ($i = 0; $i -lt $argv.Count - 1; $i++) {
        if ($argv[$i] -eq '--models-preset' -and (Test-SamePath $argv[$i + 1] $PresetPath)) { return $true }
    }
    return $false
}

# True when one of the arguments after the program is this script file.
function Test-CommandRunsScript([string]$CommandLine, [string]$ScriptPath) {
    $argv = @(Split-CommandLine $CommandLine)
    for ($i = 1; $i -lt $argv.Count; $i++) {
        if (Test-SamePath $argv[$i] $ScriptPath) { return $true }
    }
    return $false
}

function Test-TcpPortOpen([string]$HostName, [int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $wait = $client.BeginConnect($HostName, $Port, $null, $null)
        $opened = $wait.AsyncWaitHandle.WaitOne(400, $false)
        if (-not $opened) { return $false }
        $client.EndConnect($wait) | Out-Null
        return $true
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Test-SavedServicesOwned($Settings) {
    if (-not (Test-Path -LiteralPath $Settings.ServicesPidPath)) { return $false }
    $servicesPid = 0
    if (-not [int]::TryParse(([string](Get-Content -LiteralPath $Settings.ServicesPidPath -TotalCount 1)).Trim(), [ref]$servicesPid)) { return $false }
    $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$servicesPid" -ErrorAction SilentlyContinue
    if (-not $procInfo) { return $false }
    $serverPy = Join-Path $Settings.RepoRoot 'services\server.py'
    return (($procInfo.Name -match '^python') -and (Test-CommandRunsScript ([string]$procInfo.CommandLine) $serverPy))
}

# True while a process is still running. Windows PowerShell 5.1 keeps listing a stopped process for about 0.1 s, so being
# listed is not enough. A process whose state cannot be read (started as administrator) counts as running.
function Test-ProcessRunning([int]$Id) {
    $p = Get-Process -Id $Id -ErrorAction SilentlyContinue
    if (-not $p) { return $false }
    try { return -not $p.HasExited } catch { return $true }
}

function Test-RouterRunning($Settings) {
    try {
        $r = Invoke-RestMethod "$(Get-RouterBase $Settings)/health" -TimeoutSec 3
        return ($r.status -eq 'ok')
    } catch { return $false }
}

function Get-ServicesBase($Settings) {
    "http://127.0.0.1:$($Settings.ServicesPort)"
}

function Test-ServicesRunning($Settings) {
    try {
        $r = Invoke-RestMethod "$(Get-ServicesBase $Settings)/health" -TimeoutSec 3
        return ($r.status -eq 'ok')
    } catch { return $false }
}

function Get-LoadedModelState($Settings, [string]$Id) {
    $base = Get-RouterBase $Settings
    $m = (Invoke-RestMethod "$base/models" -TimeoutSec 5).data | Where-Object { $_.id -eq $Id }
    # A load that died reports "unloaded" with failed set; say failed, so a wait for it ends at once.
    if ($m) { if ($m.status.failed -eq $true) { 'failed' } else { $m.status.value } } else { $null }
}

# The llama-server process this repo started for this presets file (the saved PID, checked), or $null. Never another
# program's server.
function Get-OwnedRouterProcess($Settings) {
    $savedPid = 0
    if (-not (Test-Path -LiteralPath $Settings.PidPath)) { return $null }
    if (-not [int]::TryParse(([string](Get-Content -LiteralPath $Settings.PidPath -TotalCount 1)).Trim(), [ref]$savedPid)) { return $null }
    $info = Get-CimInstance Win32_Process -Filter "ProcessId=$savedPid" -ErrorAction SilentlyContinue
    if ($info -and $info.Name -eq 'llama-server.exe' -and (Test-CommandOwnsPreset ([string]$info.CommandLine) $Settings.PresetPath)) { return $info }
    return $null
}

# Why a running router must restart to serve these modes, or $null: its --models-max differs from what the modes
# need, or it was started without --metrics. Only the command line of a router this repo started is read.
# --- The Auto model (scripts\auto_model.py): one extra model name that picks which installed model answers ---
$script:AutoModelId = 'super-ultra-auto'

function Get-AutoModelBase($Settings) { "http://127.0.0.1:$($Settings.AutoModelPort)" }

# On only when config\auto-model.json says so (Add-Copilot-Provider.ps1 -Recipe super-ultra-auto writes it).
function Test-AutoModelEnabled($Settings) {
    if (-not (Test-Path -LiteralPath $Settings.AutoModelPath)) { return $false }
    try { return ((Get-Content -LiteralPath $Settings.AutoModelPath -Raw -Encoding UTF8 | ConvertFrom-Json).enabled -eq $true) } catch { return $false }
}

# Its server also keeps several models ready (config\ready-models.json) and sends to outside models (config\outside.json),
# so it runs when any of the three is on.
function Test-AutoModelNeeded($Settings) {
    if (Test-AutoModelEnabled $Settings) { return $true }
    if ((Get-ReadyModels $Settings).Mode -ne 'one') { return $true }
    $path = Join-Path $Settings.ConfigDir 'outside.json'
    if (-not (Test-Path -LiteralPath $path)) { return $false }
    try { return ((Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json).on -eq $true) } catch { return $false }
}

# How many models may stay loaded, from config\ready-models.json (docs\model-swapping.md): one at a time (the default, and
# what a missing or broken file means), auto (as many as fit, up to Most) or pick (the always-on models). The limits are
# those of scripts\auto_memory.py, which decides what is unloaded; the engine's own margin is the second net.
function Get-ReadyModels($Settings) {
    $keep = [pscustomobject]@{ Mode = 'one'; Most = 3; LeaveGB = $null }
    $path = Join-Path $Settings.ConfigDir 'ready-models.json'
    if (-not (Test-Path -LiteralPath $path)) { return $keep }
    try { $doc = Get-Content -LiteralPath $path -Raw -Encoding UTF8 | ConvertFrom-Json } catch { return $keep }
    if (@('auto', 'pick') -notcontains [string]$doc.mode) { return $keep }
    $keep.Mode = [string]$doc.mode
    $most = ConvertTo-InvariantDouble $doc.most
    if ($null -ne $most) { $keep.Most = [int][math]::Min([math]::Max([math]::Floor($most), 2), 8) }
    $ramGB = 32.0
    try { $ramGB = [double](Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory / 1e9 } catch {}
    $leave = ConvertTo-InvariantDouble $doc.leaveGB
    $keep.LeaveGB = if ($null -ne $leave) { [math]::Min([math]::Max($leave, 4), 512) } else { [math]::Round([math]::Min([math]::Max($ramGB / 6, 6), 12), 1) }
    # Each model keeps earlier chats in Windows memory, up to 8 GB by default. Several models share that.
    $keep | Add-Member -NotePropertyName CacheMiB -NotePropertyValue $(if ($ramGB -le 40) { 2048 } elseif ($ramGB -le 80) { 4096 } else { 8192 })
    return $keep
}

# Whether this engine knows an option (an older one would not start with it).
function Test-EngineOption($Settings, [string]$Option) {
    try { return ((Invoke-Native -DropErrors { & $Settings.LlamaServer --help } | Out-String) -match [regex]::Escape($Option)) } catch { return $false }
}

# Turns it on or off and keeps everything else in the file (the user's "prefer" choices).
function Set-AutoModelEnabled($Settings, [bool]$Enabled) {
    $doc = [pscustomobject]@{}
    if (Test-Path -LiteralPath $Settings.AutoModelPath) {
        try { $read = Get-Content -LiteralPath $Settings.AutoModelPath -Raw -Encoding UTF8 | ConvertFrom-Json; if ($read -is [pscustomobject]) { $doc = $read } } catch {}
    }
    $doc | Add-Member -NotePropertyName enabled -NotePropertyValue $Enabled -Force
    New-Item -ItemType Directory -Force $Settings.ConfigDir | Out-Null
    [IO.File]::WriteAllText($Settings.AutoModelPath, ($doc | ConvertTo-Json -Depth 5), (New-Object Text.UTF8Encoding($false)))
}

function Test-AutoModelRunning($Settings) {
    try { return ((Invoke-RestMethod "$(Get-AutoModelBase $Settings)/health" -TimeoutSec 3).model -eq $script:AutoModelId) } catch { return $false }
}

# The Auto model these scripts started (its saved PID, and only when that PID really runs this repo's auto_model.py).
function Get-OwnedAutoModelProcess($Settings) {
    $savedPid = 0
    if (-not (Test-Path -LiteralPath $Settings.AutoModelPid)) { return $null }
    if (-not [int]::TryParse(([string](Get-Content -LiteralPath $Settings.AutoModelPid -TotalCount 1)).Trim(), [ref]$savedPid)) { return $null }
    $info = Get-CimInstance Win32_Process -Filter "ProcessId=$savedPid" -ErrorAction SilentlyContinue
    if ($info -and $info.Name -match '^python' -and (Test-CommandRunsScript ([string]$info.CommandLine) (Join-Path $Settings.RepoRoot 'scripts\auto_model.py'))) { return $info }
    return $null
}

# A Python that can read this script file, or $null. Microsoft's Python Install Manager puts packaged shortcuts (py.exe,
# python.exe) on PATH; started through those, Python runs with a packaged app's private view of %APPDATA% and cannot
# open scripts kept there. So ask each candidate for its real interpreter (sys.executable) and run that file directly.
function Find-Python([string]$ScriptPath) {
    foreach ($cand in @(@('python'), @('py', '-3'))) {
        $cmd = Get-Command $cand[0] -ErrorAction SilentlyContinue
        if (-not $cmd) { continue }
        # The Store stub 'python' writes 'Python was not found' to stderr: that must not abort the search before 'py -3'.
        $exe = (Invoke-Native -DropErrors { & $cmd.Source @($cand | Select-Object -Skip 1) -c 'import sys; print(sys.executable)' } | Select-Object -Last 1)
        foreach ($try in @($exe, $cmd.Source)) {
            if (-not $try) { continue }
            Invoke-Native -DropErrors { & $try -c 'import os, sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)' $ScriptPath } | Out-Null
            if ($LASTEXITCODE -eq 0) { return $try }
        }
    }
    return $null
}

function Get-RouterRestartReason([string]$CommandLine, [int]$ModelsMax, [int]$MarginMiB = 0) {
    $argv = @(Split-CommandLine $CommandLine)
    $running = $null
    $margin = 0
    for ($i = 0; $i -lt $argv.Count - 1; $i++) {
        if ($argv[$i] -eq '--models-max') { $running = $argv[$i + 1] }
        if ($argv[$i] -eq '--models-memory-margin') { $margin = $argv[$i + 1] }
    }
    if ("$running" -ne "$ModelsMax") {
        return "it keeps up to $(if ($running) { $running } else { 'the default number of' }) model(s) loaded and the model modes now need $ModelsMax"
    }
    if ("$margin" -ne "$MarginMiB") { return 'the amount of memory to leave free changed' }
    if ($argv -notcontains '--metrics') { return 'it was started without --metrics, which the Dashboard reads' }
    return $null
}

function ConvertTo-IniValue($Value) {
    if ($Value -is [bool]) { if ($Value) { 'true' } else { 'false' } }
    elseif ($Value -is [double]) {
        # Keep the catalog's decimal spelling (1.0 stays 1.0, as in the presets).
        if ($Value -eq [math]::Truncate($Value)) { $Value.ToString('F1', [Globalization.CultureInfo]::InvariantCulture) }
        else { $Value.ToString('G', [Globalization.CultureInfo]::InvariantCulture) }
    }
    else { [string]$Value }
}

# config\overrides.json is missing until a builder tool writes one. Empty means no overrides.
function Get-PresetOverrides($Settings) {
    $path = Join-Path $Settings.ConfigDir 'overrides.json'
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
    if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
    if ($raw.Length -gt 0 -and [int]$raw[0] -eq 0xFEFF) { $raw = $raw.Substring(1) }
    $raw | ConvertFrom-Json
}

# Catalog preset keys first, then override-only keys. An override replaces the catalog value.
function Get-RecipePresetEntries($Recipe, $Overrides) {
    $written = @{}
    $entries = @()
    $recipeOv = $null
    if ($null -ne $Overrides) {
        $recipeProp = $Overrides.PSObject.Properties[$Recipe.id]
        if ($recipeProp) { $recipeOv = $recipeProp.Value }
    }
    if ($null -ne $Recipe.preset) {
        foreach ($prop in $Recipe.preset.PSObject.Properties) {
            if (-not (Test-PresetKey $prop.Name)) {
                Write-Warning "Skipping preset key '$($prop.Name)'. It is not one of the allowed router preset keys."
                continue
            }
            $value = $prop.Value
            if ($null -ne $recipeOv) {
                $ov = $recipeOv.PSObject.Properties[$prop.Name]
                if ($ov -and $null -ne $ov.Value) { $value = $ov.Value }
            }
            if (-not (Test-PresetScalar $value $prop.Name)) {
                Write-Warning "Skipping preset key '$($prop.Name)' because the value is not a single safe setting."
                continue
            }
            $entries += [pscustomobject]@{ Name = $prop.Name; Value = $value }
            $written[$prop.Name] = $true
        }
    }
    if ($null -ne $recipeOv) {
        foreach ($prop in $recipeOv.PSObject.Properties) {
            if ($written.ContainsKey($prop.Name) -or $null -eq $prop.Value) { continue }
            if (-not (Test-PresetKey $prop.Name)) {
                Write-Warning "Skipping preset key '$($prop.Name)'. It is not one of the allowed router preset keys."
                continue
            }
            if (-not (Test-PresetScalar $prop.Value $prop.Name)) {
                Write-Warning "Skipping preset key '$($prop.Name)' because the value is not a single safe setting."
                continue
            }
            $entries += [pscustomobject]@{ Name = $prop.Name; Value = $prop.Value }
        }
    }
    # The engine answers HTTP 500 to thinking off next to an effort ("Conflicting thinking
    # settings"), so an effective reasoning of off never carries reasoning-effort along,
    # whatever the catalog or the overrides say. A recipe whose catalog thinking block
    # says off "budget" cannot switch thinking off at all: keep reasoning on, end
    # thinking at once with a zero token limit, and drop the effort.
    $effectiveReasoning = $null
    foreach ($entry in $entries) {
        if ($entry.Name -eq 'reasoning') { $effectiveReasoning = $entry.Value }
    }
    if ([string]$effectiveReasoning -eq 'off') {
        $thinkingOff = $null
        if ($null -ne $Recipe.thinking -and $null -ne $Recipe.thinking.off) { $thinkingOff = [string]$Recipe.thinking.off }
        if ($thinkingOff -eq 'budget') {
            $entries = @($entries | Where-Object { $_.Name -ne 'reasoning-effort' -and $_.Name -ne 'reasoning' -and $_.Name -ne 'reasoning-budget' })
            $entries += [pscustomobject]@{ Name = 'reasoning'; Value = 'on' }
            $entries += [pscustomobject]@{ Name = 'reasoning-budget'; Value = 0 }
        } else {
            $entries = @($entries | Where-Object { $_.Name -ne 'reasoning-effort' })
        }
    }
    # A zero thinking limit breaks or does nothing on this recipe (its catalog thinking block says zeroLimit false):
    # an override of 0 becomes no limit, and the run says so.
    $zeroLimit = $true
    if ($null -ne $Recipe.thinking -and $null -ne $Recipe.thinking.zeroLimit) { $zeroLimit = [bool]$Recipe.thinking.zeroLimit }
    if (-not $zeroLimit) {
        $kept = @($entries | Where-Object { -not ($_.Name -eq 'reasoning-budget' -and [string]$_.Value -eq '0') })
        if ($kept.Count -ne $entries.Count) {
            Write-Warning ("Skipping reasoning-budget 0 for {0}: this model ignores a zero thinking limit, so no limit was written." -f $Recipe.id)
        }
        $entries = $kept
    }
    return $entries
}

# --- Fitting each model to this PC's memory ---
# RTX Spark PCs share one pool of memory between the CPU and the GPU. Windows reports a fixed carve-out as dedicated GPU
# memory (nvidia-smi memory.total) and also lets the GPU use shared system memory: NVIDIA's RTX Spark porting guide sets
# the shared size to the memory left after the carve-out minus 16 GB, clamped to 50-80% of it. A model can use about
# dedicated + shared, minus what the desktop and apps hold (FitReserveGB). On the 64 GB test PC that is 43.0 + 12.2 GB.
$script:FitReserveGB = 3.0
$script:FitContexts = @(262144, 131072, 65536, 32768)

function ConvertTo-InvariantDouble($Value) {
    $d = 0.0
    if ($null -ne $Value -and [double]::TryParse([string]$Value, [Globalization.NumberStyles]::Float, [Globalization.CultureInfo]::InvariantCulture, [ref]$d)) { return $d }
    return $null
}

# This PC's GPU memory and the part a model may use (BudgetGB), in GB (10^9 bytes, as the catalog's fitGB). $null when
# it cannot be read (no NVIDIA driver): then nothing is resized or hidden.
function Get-GpuMemoryBudget($Settings) {
    $manual = $null
    if ($Settings.PSObject.Properties['GpuMemoryGB']) { $manual = ConvertTo-InvariantDouble $Settings.GpuMemoryGB }
    if ($null -ne $manual -and $manual -gt 0) {
        return [pscustomobject]@{ Source = 'settings (GpuMemoryGB)'; DedicatedGB = $null; SharedGB = $null; UsableGB = [math]::Round($manual, 1); BudgetGB = [math]::Round($manual - $script:FitReserveGB, 1) }
    }
    $smi = Join-Path $env:SystemRoot 'System32\nvidia-smi.exe'
    if (-not (Test-Path -LiteralPath $smi)) { return $null }
    $out = $null
    # Invoke-Native: under Windows PowerShell 5.1 any stderr line from a native program throws when the caller set
    # ErrorActionPreference Stop, and the catch then turned auto-fit off.
    try { $out = Invoke-Native { & $smi --query-gpu=memory.total --format=csv,noheader,nounits } -DropErrors | Select-Object -First 1 } catch { return $null }
    $mib = ConvertTo-InvariantDouble ([string]$out).Trim()
    if ($null -eq $mib -or $mib -le 0) { return $null }
    try { $os = [double](Get-CimInstance Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory / 1e9 } catch { return $null }
    $dedicated = $mib * 1048576 / 1e9
    $shared = [math]::Min([math]::Max($os - 16, 0.5 * $os), 0.8 * $os)
    $usable = $dedicated + $shared
    [pscustomobject]@{ Source = 'measured'; DedicatedGB = [math]::Round($dedicated, 1); SharedGB = [math]::Round($shared, 1); UsableGB = [math]::Round($usable, 1); BudgetGB = [math]::Round($usable - $script:FitReserveGB, 1) }
}

function Get-RecipeContext($Recipe) {
    $c = 0
    if ($null -ne $Recipe.preset -and $Recipe.preset.PSObject.Properties['ctx-size']) { [void][int]::TryParse([string]$Recipe.preset.'ctx-size', [ref]$c) }
    return $c
}

# GPU memory (GB) a recipe needs at a context: the catalog's measured fitGB points (context -> GB, dedicated + shared,
# with its draft and projector loaded), straight-line between them (the KV cache grows in step with the context). A
# recipe without fitGB is known only at its catalog context, at memoryGB. $null = unknown.
function Get-RecipeMemoryAt($Recipe, [int]$Context) {
    $points = @()
    if ($Recipe.PSObject.Properties['fitGB'] -and $null -ne $Recipe.fitGB) {
        foreach ($p in $Recipe.fitGB.PSObject.Properties) {
            $c = 0; $g = ConvertTo-InvariantDouble $p.Value
            if ([int]::TryParse($p.Name, [ref]$c) -and $c -gt 0 -and $null -ne $g -and $g -gt 0) { $points += [pscustomobject]@{ Ctx = $c; GB = $g } }
        }
    }
    $points = @($points | Sort-Object Ctx)
    if ($points.Count -eq 0) {
        if ($Context -eq (Get-RecipeContext $Recipe)) { return ConvertTo-InvariantDouble $Recipe.memoryGB }
        return $null
    }
    foreach ($p in $points) { if ($p.Ctx -eq $Context) { return $p.GB } }
    if ($points.Count -eq 1) { return $null }
    $lo = $points[0]; $hi = $points[1]
    if ($Context -gt $points[-1].Ctx) { $lo = $points[-2]; $hi = $points[-1] }
    else { for ($i = 0; $i -lt $points.Count - 1; $i++) { if ($Context -ge $points[$i].Ctx -and $Context -le $points[$i + 1].Ctx) { $lo = $points[$i]; $hi = $points[$i + 1]; break } } }
    $slope = ($hi.GB - $lo.GB) / ($hi.Ctx - $lo.Ctx)
    return [math]::Round($lo.GB + $slope * ($Context - $lo.Ctx), 1)
}

# The largest context (the catalog's, or 128K, 64K, 32K below it) whose memory fits the budget. Status: full (catalog
# context fits), reduced (a smaller context fits), too-big (not even 32K fits), unknown (no budget or no memory figures).
function Get-RecipeFit($Recipe, $Budget) {
    $full = Get-RecipeContext $Recipe
    if ($null -eq $Budget -or $full -le 0) { return [pscustomobject]@{ Context = $full; NeedGB = $null; Status = 'unknown' } }
    $last = $null
    foreach ($c in @(@($full) + @($script:FitContexts | Where-Object { $_ -lt $full }))) {
        $need = Get-RecipeMemoryAt $Recipe $c
        if ($null -eq $need) { continue }
        if ($need -le $Budget.BudgetGB) { return [pscustomobject]@{ Context = $c; NeedGB = $need; Status = $(if ($c -eq $full) { 'full' } else { 'reduced' }) } }
        $last = $need
    }
    if ($null -eq $last) { return [pscustomobject]@{ Context = $full; NeedGB = $null; Status = 'unknown' } }
    [pscustomobject]@{ Context = 0; NeedGB = $last; Status = 'too-big' }
}

# The context a recipe runs at on this PC: a ctx-size in config\overrides.json wins; otherwise the auto-fit context.
function Get-RecipeRunContext($Settings, $Recipe, $Overrides, $Budget) {
    if ($null -ne $Overrides) {
        $ov = $Overrides.PSObject.Properties[$Recipe.id]
        if ($ov -and $null -ne $ov.Value -and $ov.Value.PSObject.Properties['ctx-size']) {
            $c = 0
            if ([int]::TryParse([string]$ov.Value.'ctx-size', [ref]$c) -and $c -gt 0) { return [pscustomobject]@{ Context = $c; Status = 'override'; NeedGB = (Get-RecipeMemoryAt $Recipe $c) } }
        }
    }
    if (-not $Settings.AutoFit) { return [pscustomobject]@{ Context = (Get-RecipeContext $Recipe); Status = 'unknown'; NeedGB = $null } }
    Get-RecipeFit $Recipe $Budget
}

# Per-model router modes from config\model-modes.json, which the app writes from its settings (the same pattern as
# config\overrides.json): swap (load on demand, the default), always (load at router start and keep loaded) or iced
# (parked: left out of the presets, not served and not offered to Copilot). A missing or broken file means every
# model is in swap mode, so a bad modes file can never hide a model by accident.
function Get-ModelModes($Settings) {
    $modes = @{}
    $path = Join-Path $Settings.ConfigDir 'model-modes.json'
    if (-not (Test-Path -LiteralPath $path)) { return $modes }
    try {
        $raw = Get-Content -LiteralPath $path -Raw -Encoding UTF8
        if ([string]::IsNullOrWhiteSpace($raw)) { return $modes }
        if ($raw.Length -gt 0 -and [int]$raw[0] -eq 0xFEFF) { $raw = $raw.Substring(1) }
        $doc = $raw | ConvertFrom-Json
        foreach ($prop in $doc.PSObject.Properties) {
            if ((Test-RecipeId ([string]$prop.Name)) -and @('swap', 'always', 'iced') -contains [string]$prop.Value) {
                $modes[[string]$prop.Name] = [string]$prop.Value
            }
        }
    } catch {
        Write-Warning "Model modes were skipped because config\model-modes.json could not be read. $($_.Exception.Message)"
    }
    return $modes
}

# The router's --models-max for these modes: one loaded slot per always-on model, plus one swap slot. Always-on models
# carry load-on-startup in the presets, and the engine never picks one of those to unload, so a swap load replaces
# the swap model instead.
# When the user lets Super Ultra decide (config\ready-models.json), the user's number counts, and the always-on models
# still leave one slot for the others.
function Get-ModelsMax($Modes, $ReadyIds, $Keep = $null) {
    $always = @($ReadyIds | Where-Object { $Modes[$_] -eq 'always' }).Count
    if ($Keep -and $Keep.Mode -eq 'auto') { return [math]::Max([int]$Keep.Most, $always + 1) }
    return $always + 1
}

# Asks the AI services to unload their idle models (they reload on their next request), so a router model that
# needs the shared GPU/NPU memory can take its turn. True when the services answered; a stopped service is fine.
function Invoke-ServicesUnloadIdle($Settings) {
    try {
        $body = @{ idle_seconds = 0 } | ConvertTo-Json
        $null = Invoke-RestMethod "$(Get-ServicesBase $Settings)/admin/unload-idle" -Method Post -ContentType 'application/json' -Body $body -TimeoutSec 30
        return $true
    } catch { return $false }
}

# Writes config\local-models.ini for recipes whose files all exist. Returns the ready recipe ids. With auto-fit on (the
# default), a recipe too big for this PC's GPU memory is left out and one that fits only with less context gets it.
# Iced recipes are left out whatever their files look like.
function Write-LocalModelsIni($Settings, $Catalog) {
    $overrides = Get-PresetOverrides $Settings
    $modes = Get-ModelModes $Settings
    $budget = $null
    if ($Settings.AutoFit) { $budget = Get-GpuMemoryBudget $Settings }
    if ($budget) { Write-Host ("Fitting models to this PC: {0} GB of GPU memory, up to {1} GB per model ({2})." -f $budget.UsableGB, $budget.BudgetGB, $budget.Source) }
    New-Item -ItemType Directory -Force $Settings.ConfigDir, $Settings.LogDir | Out-Null
    $lines = @('version = 1', '', '[*]')
    if ($null -ne $Catalog.defaults) {
        foreach ($prop in $Catalog.defaults.PSObject.Properties) {
            if (-not (Test-PresetKey $prop.Name) -or -not (Test-PresetScalar $prop.Value)) {
                Write-Warning "Skipping preset key '$($prop.Name)'. It is not one of the allowed router preset keys."
                continue
            }
            $lines += "$($prop.Name) = $(ConvertTo-IniValue $prop.Value)"
        }
    }
    $keep = Get-ReadyModels $Settings
    if ($keep.Mode -ne 'one') { $lines += "cache-ram = $($keep.CacheMiB)" }
    $ready = @()
    # A 'part' file (name-00002-of-0000N.gguf of a split model) gets no line: llama.cpp opens the other parts itself
    # from next to the first one, which the 'model' file names.
    $roleKey = @{ model = 'model'; mmproj = 'mmproj'; draft = 'spec-draft-model' }
    foreach ($recipe in $Catalog.recipes) {
        if ($modes[[string]$recipe.id] -eq 'iced') { continue }
        if (-not (Test-RecipeFilesPresent $Settings $recipe)) { continue }
        $recipeOverrides = $overrides
        $run = Get-RecipeRunContext $Settings $recipe $overrides $budget
        if ($run.Status -eq 'too-big') {
            Write-Warning ("Leaving out {0}: it needs about {1} GB of GPU memory even at a 32K context, and this PC allows {2} GB." -f $recipe.id, $run.NeedGB, $budget.BudgetGB)
            continue
        }
        if ($run.Status -eq 'reduced') {
            # Hand Get-RecipePresetEntries a ctx-size override for this recipe only, keeping its other overrides.
            $mine = [ordered]@{}
            if ($null -ne $overrides -and $overrides.PSObject.Properties[$recipe.id] -and $null -ne $overrides.PSObject.Properties[$recipe.id].Value) {
                foreach ($p in $overrides.PSObject.Properties[$recipe.id].Value.PSObject.Properties) { $mine[$p.Name] = $p.Value }
            }
            $mine['ctx-size'] = $run.Context
            $recipeOverrides = [pscustomobject]@{ $recipe.id = [pscustomobject]$mine }
            Write-Host ("  {0}: context {1}K so it fits (about {2} GB)." -f $recipe.id, [int]($run.Context / 1024), $run.NeedGB)
        }
        $ready += $recipe.id
        $lines += ''
        $lines += "[$($recipe.id)]"
        foreach ($file in $recipe.files) {
            $key = $roleKey[[string]$file.role]
            if (-not $key) { continue }
            $quoted = Format-PresetPath (Get-RecipeFilePath $Settings $file)
            if ($quoted) { $lines += "$key = $quoted" }
        }
        foreach ($entry in @(Get-RecipePresetEntries $recipe $recipeOverrides)) {
            $lines += "$($entry.Name) = $(ConvertTo-IniValue $entry.Value)"
        }
        # Always on: the router loads it when it starts, and the engine never unloads it to make room for another model.
        if ($modes[[string]$recipe.id] -eq 'always') { $lines += 'load-on-startup = true' }
    }
    # UTF-8 without a BOM: the engine opens model paths as UTF-8, and ascii turned every non-ASCII character of a path
    # (a profile folder such as C:\Users\Jos<e-acute>) into '?', so no model loaded.
    [IO.File]::WriteAllLines($Settings.PresetPath, [string[]]$lines, (New-Object Text.UTF8Encoding $false))
    foreach ($id in $ready) { Write-Output $id }
}

# --- Checks used when a recipe, an override, or a download is turned into a command ---

function Test-RecipeId([string]$Id) {
    if ([string]::IsNullOrWhiteSpace($Id) -or $Id.Length -gt 80) { return $false }
    return $Id -match '^[a-z0-9][a-z0-9._-]*$'
}

function Test-SaveAsName([string]$Name) {
    # A file name only. No folder, no '..', no Windows device name (CON, NUL, COM1, ...).
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.Length -gt 180) { return $false }
    if ($Name.Contains('\') -or $Name.Contains('/') -or $Name.Contains('..')) { return $false }
    if ($Name -match '[\x00-\x1f]' -or $Name.EndsWith('.') -or $Name.EndsWith(' ')) { return $false }
    $devices = @('CON', 'PRN', 'AUX', 'NUL', 'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9', 'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9')
    $stem = ($Name -split '\.', 2)[0]
    if ($devices -contains $stem.ToUpperInvariant()) { return $false }
    return $Name -match '^[A-Za-z0-9][A-Za-z0-9 ._()\-]*\.[A-Za-z0-9]+$'
}

function Test-PathUnderRoot([string]$Path, [string]$Root) {
    try {
        $full = [System.IO.Path]::GetFullPath($Path)
        $base = [System.IO.Path]::GetFullPath($Root)
    } catch { return $false }
    if (-not $base.EndsWith('\')) { $base += '\' }
    return $full.StartsWith($base, [System.StringComparison]::OrdinalIgnoreCase)
}

function Test-AbsoluteModelPath([string]$Path) {
    if ([string]::IsNullOrWhiteSpace($Path) -or $Path -match '[\r\n\x00]') { return $false }
    $expanded = [Environment]::ExpandEnvironmentVariables($Path)
    if (-not [System.IO.Path]::IsPathRooted($expanded)) { return $false }
    foreach ($part in $expanded.Split([char[]]@('\', '/'))) {
        if ($part -eq '..') { return $false }
    }
    return $true
}

function Get-RecipeDownloadPath($Settings, $File) {
    # Downloads always land in the models folder, under the saveAs name. absolutePath is ignored
    # here so a custom recipe cannot aim a download at an arbitrary file.
    $name = [string]$File.saveAs
    if (-not (Test-SaveAsName $name)) { return $null }
    $dest = Join-Path $Settings.ModelsDir $name
    if (-not (Test-PathUnderRoot $dest $Settings.ModelsDir)) { return $null }
    return [System.IO.Path]::GetFullPath($dest)
}

function Test-PresetKey([string]$Name) {
    # Keys the shipped recipes already write, plus the keys the builder is allowed to override.
    # Anything else (host, port, lora, api-key, ...) is not written into the router preset.
    $allowed = @(
        'ctx-size', 'ubatch-size', 'batch-size', 'spec-draft-n-max', 'spec-type',
        'cache-type-k', 'cache-type-v', 'flash-attn', 'fit',
        'spec-draft-ngl', 'temp', 'top-k', 'top-p', 'min-p', 'repeat-penalty', 'reasoning',
        'reasoning-effort', 'reasoning-budget', 'reasoning-budget-message',
        'n-gpu-layers', 'jinja', 'parallel', 'load-mode', 'no-host', 'image-min-tokens'
    )
    return $allowed -contains $Name
}

function Test-PresetScalar($Value, $Key = $null) {
    # One number, one boolean, or one short token. A space or a shell character would let a
    # custom recipe smuggle extra router flags through an otherwise allowed key.
    if ($null -eq $Value) { return $false }
    $ok = $Value -is [string] -or $Value -is [bool] -or $Value -is [byte] -or $Value -is [int16] -or $Value -is [int] -or $Value -is [long] -or $Value -is [decimal] -or $Value -is [single] -or $Value -is [double]
    if (-not $ok) { return $false }
    $text = [string]$Value
    # The limit message is a short human sentence, not a flag: letters, numbers, spaces and
    # plain punctuation only, on one line. The router reads the whole line as the value.
    if ($Value -is [string] -and $Key -eq 'reasoning-budget-message') {
        if ($text.Length -lt 1 -or $text.Length -gt 120) { return $false }
        if ($text -match '[\r\n\x00]') { return $false }
        return $text -match '^[A-Za-z0-9 .,;:!?()_+-]+$'
    }
    if ($text.Length -gt 80) { return $false }
    if ($text -match '[\r\n\x00]') { return $false }
    if ($Value -is [string] -and $text -notmatch '^[A-Za-z0-9][A-Za-z0-9._,+-]*$') { return $false }
    return $true
}

function Test-Sha256String([string]$Value) {
    return ($Value -match '^[0-9a-fA-F]{64}$')
}

function Test-HuggingFaceRepo([string]$Repo) {
    if ([string]::IsNullOrWhiteSpace($Repo) -or $Repo.Length -gt 200) { return $false }
    return $Repo -match '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}/[A-Za-z0-9][A-Za-z0-9._-]{0,120}$'
}

function Test-HuggingFaceRelPath([string]$RelativePath) {
    if ([string]::IsNullOrWhiteSpace($RelativePath) -or $RelativePath.Length -gt 300) { return $false }
    if ($RelativePath.Contains('\') -or $RelativePath.Contains('..')) { return $false }
    foreach ($part in ($RelativePath -split '/')) {
        if ($part -notmatch '^[A-Za-z0-9][A-Za-z0-9._+-]*$') { return $false }
    }
    return $true
}

function Get-DownloadPolicy([string]$DownloadBase) {
    $uri = $null
    if (-not [Uri]::TryCreate(([string]$DownloadBase).Trim(), [UriKind]::Absolute, [ref]$uri)) { return $null }
    if ($uri.UserInfo) { return $null }
    $hostName = $uri.IdnHost.ToLowerInvariant()
    if ($uri.Scheme -eq 'https' -and $hostName -eq 'huggingface.co') {
        return [pscustomobject]@{ Kind = 'huggingface'; Scheme = 'https' }
    }
    if ($uri.Scheme -eq 'https' -and $hostName -eq 'developer.download.nvidia.com') {
        return [pscustomobject]@{ Kind = 'nvidia'; Scheme = 'https' }
    }
    # Loopback HTTP is only for the script tests. A recipe cannot set this, and redirects cannot leave the machine.
    $allowLoop = [Environment]::GetEnvironmentVariable('SURFACE_ULTRA_ALLOW_LOOPBACK_DOWNLOAD')
    if ($allowLoop -eq '1' -and $uri.Scheme -eq 'http' -and ($hostName -eq '127.0.0.1' -or $hostName -eq 'localhost')) {
        return [pscustomobject]@{ Kind = 'loopback'; Scheme = 'http' }
    }
    return $null
}

function Test-RedirectTarget([string]$EffectiveUrl, $Policy) {
    if ($null -eq $Policy) { return $false }
    $uri = $null
    if (-not [Uri]::TryCreate($EffectiveUrl, [UriKind]::Absolute, [ref]$uri)) { return $false }
    if ($uri.UserInfo) { return $false }
    if ($uri.Scheme -ne $Policy.Scheme) { return $false }
    $hostName = $uri.IdnHost.ToLowerInvariant()
    if ($Policy.Kind -eq 'huggingface') {
        return ($hostName -eq 'huggingface.co' -or $hostName.EndsWith('.huggingface.co') -or $hostName -eq 'hf.co' -or $hostName.EndsWith('.hf.co'))
    }
    if ($Policy.Kind -eq 'nvidia') {
        return ($hostName -eq 'developer.download.nvidia.com' -or $hostName.EndsWith('.download.nvidia.com'))
    }
    if ($Policy.Kind -eq 'loopback') {
        return ($hostName -eq '127.0.0.1' -or $hostName -eq 'localhost')
    }
    return $false
}

function Get-ModelFileUrl([string]$DownloadBase, [string]$Repo, [string]$RelativePath) {
    $policy = Get-DownloadPolicy $DownloadBase
    if (-not $policy) { return $null }
    if (-not (Test-HuggingFaceRepo $Repo) -or -not (Test-HuggingFaceRelPath $RelativePath)) { return $null }
    $segments = @()
    foreach ($part in ($RelativePath -split '/')) { $segments += [Uri]::EscapeDataString($part) }
    $base = ([string]$DownloadBase).TrimEnd('/')
    $url = "$base/$Repo/resolve/main/$($segments -join '/')"
    $uri = $null
    if (-not [Uri]::TryCreate($url, [UriKind]::Absolute, [ref]$uri)) { return $null }
    if ($uri.UserInfo -or $uri.Scheme -ne $policy.Scheme) { return $null }
    $hostName = $uri.IdnHost.ToLowerInvariant()
    if ($Policy.Kind -eq 'loopback') {
        if ($hostName -ne '127.0.0.1' -and $hostName -ne 'localhost') { return $null }
    } elseif ($hostName -ne 'huggingface.co' -and $Policy.Kind -eq 'huggingface') {
        return $null
    } elseif ($Policy.Kind -eq 'nvidia' -and $hostName -ne 'developer.download.nvidia.com') {
        return $null
    }
    return $uri.AbsoluteUri
}

# One curl run that resumes $Destination. curl drops the connection when it stays under $MinBytesPerSec for
# $StallSeconds; the caller resumes on a fresh one. HttpCode is the last HTTP status (0 when none arrived).
function Invoke-ResumableDownload([string]$Url, [string]$Destination, $Policy, [int]$MinBytesPerSec, [int]$StallSeconds = 60) {
    $proto = $Policy.Scheme
    $output = & curl.exe -L --fail -s -S -C - --proto "=$proto" --proto-redir "=$proto" --max-redirs 5 --connect-timeout 30 --speed-limit $MinBytesPerSec --speed-time $StallSeconds -o $Destination -w "%{http_code} %{url_effective}" $Url
    $code = $LASTEXITCODE
    $effective = ''
    $http = 0
    if ($output) {
        $last = ([string]@($output)[-1]).Trim()
        if ($last -match '^(\d{3}) (.*)$') { $http = [int]$Matches[1]; $effective = $Matches[2] } else { $effective = $last }
    }
    return [pscustomobject]@{ ExitCode = $code; EffectiveUrl = $effective.Trim(); HttpCode = $http }
}

# curl exit codes worth resuming after: DNS, connect, HTTP/2, partial transfer, timeout or stall, TLS handshake,
# empty reply, send or receive failure. Anything else (a refused redirect, a bad URL, a disk write error) stops.
$script:TransientCurlExits = @(5, 6, 7, 16, 18, 28, 35, 52, 55, 56, 92)

# HTTP answers that mean "try again later" rather than "this file is not here".
function Test-TransientHttpStatus([int]$Status) {
    return ($Status -eq 0 -or $Status -eq 408 -or $Status -eq 425 -or $Status -eq 429 -or $Status -ge 500)
}

function Format-CmdExeArg([string]$Value) {
    # One argument inside a batch file. % and ! stay literal. A quote is refused:
    # cmd.exe cannot keep a single quote inside this kind of argument.
    # A trailing backslash would escape the closing quote (doubling it does too), so a
    # directory's trailing slash is removed. C:\ becomes C:\. which is the same folder.
    if ($null -eq $Value) { return '""' }
    if ($Value -match '[\r\n"]') { throw 'A build path contains a new line or a quote, so it was refused.' }
    $text = $Value
    while ($text.Length -gt 3 -and $text.EndsWith('\')) { $text = $text.Substring(0, $text.Length - 1) }
    if ($text.EndsWith('\')) { $text += '.' }
    # build-run.cmd turns delayed expansion off, so ! is literal: escaping it as ^! left the caret in the path.
    $escaped = $text.Replace('%', '%%')
    return '"' + $escaped + '"'
}

function Format-CmdSet([string]$Name, [string]$Value, [string]$ExpandName) {
    # A set "NAME=value" line. User text is literal. ExpandName, when passed, is one variable
    # this script chooses to expand (the PATH prepend). It is not taken from a recipe.
    # set "NAME=value\" keeps one trailing backslash, unlike other cmd commands.
    if ($Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw 'A build variable name is not valid.' }
    if ($null -eq $Value) { $Value = '' }
    if ($Value -match '[\r\n"]') { throw 'A build path contains a new line or a quote, so it was refused.' }
    if ($ExpandName -and $ExpandName -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw 'A build variable name is not valid.' }
    $escaped = $Value.Replace('%', '%%')
    $tail = ''
    if ($ExpandName) { $tail = '%' + $ExpandName + '%' }
    return "set `"$Name=$escaped$tail`""
}

function Test-ZipEntrySafeName([string]$Name) {
    if ([string]::IsNullOrWhiteSpace($Name) -or $Name.Length -gt 180) { return $false }
    if ($Name.Contains('\') -or $Name.Contains('/') -or $Name.Contains('..') -or $Name.Contains(':')) { return $false }
    if ($Name -match '[\x00-\x1f]') { return $false }
    return $Name -match '^[A-Za-z0-9][A-Za-z0-9._+-]*$'
}

function Test-ZipRelativePath([string]$FullName) {
    if ([string]::IsNullOrWhiteSpace($FullName)) { return $false }
    $rel = $FullName.Replace('\', '/')
    if ($rel.StartsWith('/') -or $rel.Contains(':')) { return $false }
    foreach ($part in $rel.Split('/')) {
        if ($part -eq '..') { return $false }
    }
    return $true
}

function Expand-ZipSafe([string]$ZipPath, [string]$Destination) {
    # Every entry stays under Destination. A '..' entry is refused and nothing is executed.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $root = [System.IO.Path]::GetFullPath($Destination)
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $ZipPath).Path)
    try {
        foreach ($entry in $zip.Entries) {
            if (-not (Test-ZipRelativePath $entry.FullName)) {
                throw "Refusing zip entry '$($entry.FullName)'."
            }
            $rel = $entry.FullName.Replace('/', '\')
            if ([string]::IsNullOrWhiteSpace($rel)) { continue }
            $dest = [System.IO.Path]::GetFullPath((Join-Path $root $rel))
            if (-not (Test-PathUnderRoot $dest $root)) { throw "Refusing zip entry '$($entry.FullName)'." }
            if ($rel.EndsWith('\')) {
                New-Item -ItemType Directory -Force -Path $dest | Out-Null
                continue
            }
            $parent = Split-Path -Parent $dest
            if ($parent) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
        }
    } finally { $zip.Dispose() }
}

function Expand-NamedZipEntries([string]$ZipPath, [string]$Destination, [string[]]$Names) {
    # Extract by the entry's file name into Destination, never by its path inside the zip.
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $root = [System.IO.Path]::GetFullPath($Destination)
    New-Item -ItemType Directory -Force -Path $root | Out-Null
    $zip = [System.IO.Compression.ZipFile]::OpenRead((Resolve-Path -LiteralPath $ZipPath).Path)
    $written = @()
    try {
        foreach ($entry in $zip.Entries) {
            if ($Names -notcontains $entry.Name) { continue }
            if (-not (Test-ZipRelativePath $entry.FullName) -or -not (Test-ZipEntrySafeName $entry.Name)) {
                throw "Refusing zip entry '$($entry.FullName)'."
            }
            $dest = [System.IO.Path]::GetFullPath((Join-Path $root $entry.Name))
            if (-not (Test-PathUnderRoot $dest $root)) { throw "Refusing zip entry '$($entry.FullName)'." }
            [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $dest, $true)
            $written += $entry.Name
        }
    } finally { $zip.Dispose() }
    return $written
}
