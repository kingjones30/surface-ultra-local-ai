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

function Get-RecipeCatalog($Settings) {
    if (-not (Test-Path $Settings.CatalogPath)) { throw "Catalog not found: $($Settings.CatalogPath)" }
    Get-Content $Settings.CatalogPath -Raw | ConvertFrom-Json
}

function Get-RecipeFilePath($Settings, $File) {
    Join-Path $Settings.ModelsDir $File.saveAs
}

function Test-RecipeFilesPresent($Settings, $Recipe) {
    foreach ($f in $Recipe.files) {
        if (-not (Test-Path (Get-RecipeFilePath $Settings $f))) { return $false }
    }
    return $true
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
