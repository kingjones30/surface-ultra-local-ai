# Publishes this PC's downloaded models to Hermes Agent as one provider, "super-ultra", that points at the local
# model router, so every model Super Ultra serves can be picked in Hermes. Hermes writes the change itself
# (hermes config set), so the rest of its settings stay as they are. No account and no key: the router is on this PC.
# Run it again after downloading a model; it replaces the list.
#   .\scripts\Add-Hermes-Provider.ps1
#   .\scripts\Add-Hermes-Provider.ps1 -Default gemma-4-12b-fast     (also make that model Hermes' default)
#   .\scripts\Add-Hermes-Provider.ps1 -Remove
param(
    [string]$Default,
    [switch]$Remove
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"

$ProviderKey = 'super-ultra'
# Hermes refuses to start a session on a model with less context than this.
$HermesMinContext = 64000

# Checked before anything else runs: the id is passed to Hermes as a value.
if ($Default -and -not (Test-RecipeId $Default)) {
    Write-Host "'$Default' is not a recipe id." -ForegroundColor Red
    exit 1
}
if ($Default -and $Remove) {
    Write-Host '-Default and -Remove cannot be used together.' -ForegroundColor Red
    exit 1
}

$hermes =Get-Command hermes.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $hermes) {
    Write-Host 'Hermes Agent is not installed on this PC (hermes.exe is not on PATH). Install Hermes Agent, then run this again.' -ForegroundColor Red
    exit 1
}

# Runs the Hermes CLI with an argument array. Output on stderr is not an error here: the exit code says how it went.
function Invoke-Hermes([string[]]$HermesArgs) {
    $ErrorActionPreference = 'Continue'
    $out = @(& $hermes.Source @HermesArgs 2>&1 | ForEach-Object { "$_" })
    [pscustomobject]@{ Code = $LASTEXITCODE; Text = ($out -join "`n").Trim() }
}

function Test-OurDefault {
    $current = Invoke-Hermes @('config', 'get', 'model.provider')
    return ($current.Code -eq 0 -and $current.Text -eq "custom:$ProviderKey")
}

if ($Remove) {
    $wasDefault = Test-OurDefault
    $gone = Invoke-Hermes @('config', 'unset', "providers.$ProviderKey")
    if ($gone.Code -ne 0 -and $gone.Text -notmatch 'not set') {
        Write-Host "Hermes did not remove the Super Ultra models: $($gone.Text)" -ForegroundColor Red
        exit 1
    }
    if ($wasDefault) {
        # Hermes would otherwise start on a provider that is gone. It asks for a model on its next start.
        foreach ($key in 'model.provider', 'model.default') { $null = Invoke-Hermes @('config', 'unset', $key) }
        Write-Host 'Hermes used a Super Ultra model as its default; pick another model in Hermes (hermes model).'
    }
    Write-Host 'The Super Ultra models are no longer listed in Hermes Agent.' -ForegroundColor Green
    exit 0
}

$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings
$overrides = Get-PresetOverrides $settings
$modes = Get-ModelModes $settings
$budget = $null
if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }

# The same models the router serves (files on disk, not iced, fits this PC), at the context it serves them with.
$published = [ordered]@{}
$leftOut = @()
foreach ($recipe in $catalog.recipes) {
    $id = [string]$recipe.id
    if (-not (Test-RecipeId $id)) { continue }
    if ($modes[$id] -eq 'iced') { continue }
    if (-not (Test-RecipeFilesPresent $settings $recipe)) { continue }
    $run = Get-RecipeRunContext $settings $recipe $overrides $budget
    if ($run.Status -eq 'too-big') { $leftOut += "${id}: too big for this PC"; continue }
    $context = [int]$run.Context
    if ($context -le 0) { $context = [int](Get-RecipeContext $recipe) }
    if ($context -lt $HermesMinContext) {
        $leftOut += ("{0}: runs with a {1}K context on this PC, and Hermes needs at least 64K" -f $id, [int]($context / 1024))
        continue
    }
    $published[$id] = $context
}
if ($published.Count -eq 0) {
    Write-Host 'No downloaded model can be used in Hermes yet. Download a model first (.\scripts\Get-Model.ps1 -List).' -ForegroundColor Red
    foreach ($line in $leftOut) { Write-Host "  $line" }
    exit 1
}
if ($Default -and -not $published.Contains($Default)) {
    Write-Host "$Default is not one of the models published to Hermes (it is not downloaded, is iced, or does not fit)." -ForegroundColor Red
    exit 1
}
$providerDefault = if ($Default) { $Default } else { @($published.Keys)[0] }

# One YAML flow mapping, written by Hermes in one call. Single-quoted scalars: Windows PowerShell drops double quotes
# from native arguments, and a quoted id stays a string (an id like 1.5 would otherwise be read as a number).
$base = "$(Get-RouterBase $settings)/v1"
$models = (@($published.Keys) | ForEach-Object { "'$_': {context_length: $($published[$_])}" }) -join ', '
$entry = "{name: 'Super Ultra', base_url: '$base', api_mode: chat_completions, default_model: '$providerDefault', models: {$models}}"
$set = Invoke-Hermes @('config', 'set', "providers.$ProviderKey", $entry)
if ($set.Code -ne 0) {
    Write-Host "Hermes did not accept the Super Ultra models: $($set.Text)" -ForegroundColor Red
    exit 1
}
if ($Default) {
    foreach ($pair in @(@('model.provider', "custom:$ProviderKey"), @('model.default', $Default))) {
        $r = Invoke-Hermes @('config', 'set', $pair[0], $pair[1])
        if ($r.Code -ne 0) {
            Write-Host "Hermes did not make $Default its default model: $($r.Text)" -ForegroundColor Red
            exit 1
        }
    }
}

Write-Host ("Published {0} model(s) to Hermes Agent as 'Super Ultra' ({1}):" -f $published.Count, $base) -ForegroundColor Green
foreach ($id in $published.Keys) { Write-Host ("  {0}  ({1}K context)" -f $id, [int]($published[$id] / 1024)) }
if ($leftOut.Count) {
    Write-Host 'Left out:'
    foreach ($line in $leftOut) { Write-Host "  $line" }
}
if ($Default) { Write-Host "Hermes now starts with $Default." }
Write-Host "In Hermes, choose Super Ultra in the model picker, or type: /model <model> --provider $ProviderKey"
if (-not (Test-RouterRunning $settings)) {
    Write-Host 'The model router is not running. Start it (.\scripts\Start-Local-Models.ps1) before you chat in Hermes.' -ForegroundColor Yellow
}
exit 0
