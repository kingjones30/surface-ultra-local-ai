# Shared helpers for the Surface Ultra local-AI scripts: load settings (with
# SURFACE_ULTRA_<NAME> environment overrides), resolve paths, read the recipe
# catalog and check the model router. Dot-sourced by the other scripts.
#   . .\scripts\common.ps1; $s = Get-SurfaceUltraSettings
$ErrorActionPreference = 'Stop'

function Get-RepoRoot {
    # scripts\common.ps1 lives one level below the repo root.
    Split-Path $PSScriptRoot -Parent
}

function ConvertTo-AbsolutePath([string]$Path, [string]$Base) {
    $expanded = [Environment]::ExpandEnvironmentVariables($Path)
    if ([IO.Path]::IsPathRooted($expanded)) { return $expanded }
    Join-Path $Base $expanded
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
    }
    $values = @{}
    foreach ($k in $defaults.Keys) { $values[$k] = $defaults[$k] }

    foreach ($name in 'settings.example.json', 'settings.json') {
        $file = Join-Path $root "config\$name"
        if (Test-Path $file) {
            $json = Get-Content $file -Raw | ConvertFrom-Json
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
        RouterPort      = [int]$values.RouterPort
        ListenAddress   = [string]$values.ListenAddress
        HfCacheDir      = $hfCache
        ServicesDir     = $servicesDir
        ServicesPort    = [int]$values.ServicesPort
        ServicesPidPath = (Join-Path $root 'config\services.pid')
        ServicesPython  = (Join-Path $root 'services\.venv\Scripts\python.exe')
        TensorRtDir     = (Join-Path $root 'bin\tensorrt')
        CudlaDll        = (Join-Path $root 'bin\cudla\bin\arm64\cudla.dll')
        ConfigDir       = (Join-Path $root 'config')
        CatalogPath     = (Join-Path $root 'recipes\catalog.json')
        PresetPath      = (Join-Path $root 'config\local-models.ini')
        PidPath         = (Join-Path $root 'config\router.pid')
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
        $raw = Get-Content -LiteralPath $path -Raw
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
    if (-not (Test-Path $Settings.CatalogPath)) { throw "Catalog not found: $($Settings.CatalogPath)" }
    $catalog = Get-Content $Settings.CatalogPath -Raw | ConvertFrom-Json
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
        return (ConvertTo-AbsolutePath $abs $Settings.RepoRoot)
    }
    Join-Path $Settings.ModelsDir ([string]$File.saveAs)
}

function Test-RecipeFilesPresent($Settings, $Recipe) {
    foreach ($f in $Recipe.files) {
        if (-not (Test-Path -LiteralPath (Get-RecipeFilePath $Settings $f))) { return $false }
    }
    return $true
}

function Format-PresetPath([string]$Path) {
    if ($Path -match '[\s#;"]') { return '"' + ($Path.Replace('"', '\"')) + '"' }
    return $Path
}

# One argv element, quoted the way CommandLineToArgvW reads it. A single string of these
# is what Start-Process and ProcessStartInfo must receive on Windows PowerShell 5.1.
function Format-WindowsArg([string]$Arg) {
    if ($null -eq $Arg -or $Arg.Length -eq 0) { return '""' }
    if ($Arg -notmatch "[\t\n\v\f `"]") { return $Arg }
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

function Test-CommandOwnsPreset([string]$CommandLine, [string]$PresetPath) {
    if ([string]::IsNullOrWhiteSpace($CommandLine) -or [string]::IsNullOrWhiteSpace($PresetPath)) { return $false }
    if ($CommandLine -notmatch '--models-preset') { return $false }
    $full = [System.IO.Path]::GetFullPath($PresetPath)
    return $CommandLine.ToLowerInvariant().Contains($full.ToLowerInvariant())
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
    if (-not [int]::TryParse((Get-Content -LiteralPath $Settings.ServicesPidPath -TotalCount 1).Trim(), [ref]$servicesPid)) { return $false }
    $procInfo = Get-CimInstance Win32_Process -Filter "ProcessId=$servicesPid" -ErrorAction SilentlyContinue
    if (-not $procInfo) { return $false }
    $serverPy = [System.IO.Path]::GetFullPath((Join-Path $Settings.RepoRoot 'services\server.py'))
    $cmd = [string]$procInfo.CommandLine
    return (($procInfo.Name -match '^python') -and $cmd.ToLowerInvariant().Contains($serverPy.ToLowerInvariant()))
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
    if ($m) { $m.status.value } else { $null }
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
    if (-not (Test-Path $path)) { return $null }
    $raw = Get-Content $path -Raw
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
    foreach ($prop in $Recipe.preset.PSObject.Properties) {
        $value = $prop.Value
        if ($null -ne $recipeOv) {
            $ov = $recipeOv.PSObject.Properties[$prop.Name]
            if ($ov -and $null -ne $ov.Value) { $value = $ov.Value }
        }
        $entries += [pscustomobject]@{ Name = $prop.Name; Value = $value }
        $written[$prop.Name] = $true
    }
    if ($null -ne $recipeOv) {
        foreach ($prop in $recipeOv.PSObject.Properties) {
            if (-not $written.ContainsKey($prop.Name) -and $null -ne $prop.Value) {
                $entries += [pscustomobject]@{ Name = $prop.Name; Value = $prop.Value }
            }
        }
    }
    return $entries
}

# Writes config\local-models.ini for recipes whose files all exist. Returns the ready recipe ids.
function Write-LocalModelsIni($Settings, $Catalog) {
    $overrides = Get-PresetOverrides $Settings
    New-Item -ItemType Directory -Force $Settings.ConfigDir, $Settings.LogDir | Out-Null
    $lines = @('version = 1', '', '[*]')
    foreach ($prop in $Catalog.defaults.PSObject.Properties) {
        $lines += "$($prop.Name) = $(ConvertTo-IniValue $prop.Value)"
    }
    $ready = @()
    $roleKey = @{ model = 'model'; mmproj = 'mmproj'; draft = 'spec-draft-model' }
    foreach ($recipe in $Catalog.recipes) {
        if (-not (Test-RecipeFilesPresent $Settings $recipe)) { continue }
        $ready += $recipe.id
        $lines += ''
        $lines += "[$($recipe.id)]"
        foreach ($file in $recipe.files) {
            $key = $roleKey[[string]$file.role]
            if ($key) { $lines += "$key = $(Format-PresetPath (Get-RecipeFilePath $Settings $file))" }
        }
        foreach ($entry in @(Get-RecipePresetEntries $recipe $overrides)) {
            $lines += "$($entry.Name) = $(ConvertTo-IniValue $entry.Value)"
        }
    }
    Set-Content -Path $Settings.PresetPath -Value $lines -Encoding ascii
    foreach ($id in $ready) { Write-Output $id }
}
