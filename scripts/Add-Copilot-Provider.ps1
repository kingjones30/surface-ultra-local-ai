# Adds, updates, or removes one recipe as a custom model provider in the GitHub
# Copilot app, pointing at the local model router. Copilot must be closed; its
# database is backed up first (dated backup next to data.db).
#   .\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast
#   .\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast -Remove
# The recipe name super-ultra-auto is the Auto model (docs\auto-model.md): adding it also turns it on and starts it,
# removing it turns it off.
#   .\scripts\Add-Copilot-Provider.ps1 -Recipe super-ultra-auto
param(
    [Parameter(Mandatory)][string]$Recipe,
    [switch]$Remove,
    [int]$MaxOutput = 8192
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings
$auto = $Recipe -eq $AutoModelId
$entry = $catalog.recipes | Where-Object { $_.id -eq $Recipe }
if ($auto) {
    # Copilot gets the largest prompt any ready model can take, and images when one can read them; the Auto model then
    # only ever picks a model that can hold the chat it was sent.
    $entry = [pscustomobject]@{ id = $AutoModelId; title = 'Auto (Super Ultra picks the model)'; copilot = [pscustomobject]@{ name = 'Super Ultra Auto'; vision = $false; maxPromptTokens = 0 } }
}
if (-not $entry) {
    Write-Host "No recipe named '$Recipe'. Run .\scripts\Get-Model.ps1 -List to see the recipes." -ForegroundColor Red
    exit 1
}
# The GitHub Copilot app runs as github.exe from its install folder ("...\Programs\GitHub Copilot\"). It keeps its
# database open and would overwrite the change, so it must be closed first.
$copilotProcs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Path -and $_.Path -like '*\GitHub Copilot\*' })
if ($copilotProcs.Count -gt 0) {
    Write-Host "The GitHub Copilot app is running. Close it first, then run this again." -ForegroundColor Red
    exit 1
}
$pythonExe = Find-Python (Join-Path $PSScriptRoot 'copilot_provider.py')
if (-not $pythonExe) {
    Write-Host "Python not found (or it cannot read $PSScriptRoot). Install Python 3, then run this again." -ForegroundColor Red
    exit 1
}
$python = [pscustomobject]@{ Source = $pythonExe }
$base = if ($auto) { Get-AutoModelBase $settings } else { Get-RouterBase $settings }
# On a PC with less memory the router runs this recipe with a smaller context (auto-fit, or a ctx-size in
# config\overrides.json). Copilot must not send more than fits: prompt limit = that context minus the output reserve.
$maxPrompt = [int]$entry.copilot.maxPromptTokens
if (-not $Remove -and $auto) {
    $budget = $null
    if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }
    $modes = Get-ModelModes $settings
    $overrides = Get-PresetOverrides $settings
    foreach ($r in $catalog.recipes) {
        if ($modes[[string]$r.id] -eq 'iced' -or -not (Test-RecipeFilesPresent $settings $r)) { continue }
        $run = Get-RecipeRunContext $settings $r $overrides $budget
        if ($run.Status -eq 'too-big') { continue }
        $maxPrompt = [Math]::Max($maxPrompt, [int]$run.Context - $MaxOutput)
        if ($r.copilot.vision) { $entry.copilot.vision = $true }
    }
    if ($maxPrompt -le 0) {
        Write-Host 'No model is downloaded yet, so there is nothing for Auto to pick from. Download one first.' -ForegroundColor Red
        exit 1
    }
}
elseif (-not $Remove) {
    $budget = $null
    if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }
    $run = Get-RecipeRunContext $settings $entry (Get-PresetOverrides $settings) $budget
    if ($run.Status -eq 'too-big') {
        Write-Host ("{0} needs about {1} GB of GPU memory even at a 32K context; this PC allows {2} GB, so the router leaves it out. Pick a smaller model." -f $entry.id, $run.NeedGB, $budget.BudgetGB) -ForegroundColor Red
        exit 1
    }
    if ($run.Context -gt $MaxOutput -and ($run.Context - $MaxOutput) -lt $maxPrompt) {
        $maxPrompt = $run.Context - $MaxOutput
        Write-Host ("This PC runs {0} with a {1}K context, so Copilot may send up to {2} prompt tokens." -f $entry.id, [int]($run.Context / 1024), $maxPrompt)
    }
}
if ($Remove) {
    $pyArgs = @(
        "$PSScriptRoot\copilot_provider.py",
        '--remove',
        '--name', $entry.copilot.name,
        '--model', $entry.id,
        '--base-url', "$base/v1"
    )
}
else {
    $pyArgs = @(
        "$PSScriptRoot\copilot_provider.py",
        '--name', $entry.copilot.name,
        '--model', $entry.id,
        '--display', $entry.title,
        '--base-url', "$base/v1",
        '--max-prompt', "$maxPrompt",
        '--max-output', "$MaxOutput"
    )
    if ($entry.copilot.vision) { $pyArgs += '--vision' }
}
& $python.Source @pyArgs
$code = $LASTEXITCODE
if ($auto -and $code -eq 0) {
    Set-AutoModelEnabled $settings (-not $Remove)
    if ($Remove -and -not (Test-AutoModelNeeded $settings)) { & (Join-Path $PSScriptRoot 'Stop-Auto-Model.ps1') } else { & (Join-Path $PSScriptRoot 'Start-Auto-Model.ps1') }
    $code = $LASTEXITCODE
}
exit $code
