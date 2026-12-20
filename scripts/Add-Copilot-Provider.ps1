# Adds, updates, or removes one recipe as a custom model provider in the GitHub
# Copilot app, pointing at the local model router. Copilot must be closed; its
# database is backed up first (dated backup next to data.db).
#   .\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast
#   .\scripts\Add-Copilot-Provider.ps1 -Recipe minicpm-v-4.7-fast -Remove
param(
    [Parameter(Mandatory)][string]$Recipe,
    [switch]$Remove,
    [int]$MaxOutput = 8192
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings
$entry = $catalog.recipes | Where-Object { $_.id -eq $Recipe }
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
# Find a Python that can read this script folder. Microsoft's Python Install Manager puts packaged shortcuts (py.exe,
# python.exe) on PATH; started through those, Python runs with a packaged app's private view of %APPDATA% and cannot
# open scripts kept there. So ask each candidate for its real interpreter (sys.executable) and run that file directly.
$pyScript = Join-Path $PSScriptRoot 'copilot_provider.py'
$pythonExe = $null
foreach ($cand in @(@('python'), @('py', '-3'))) {
    $cmd = Get-Command $cand[0] -ErrorAction SilentlyContinue
    if (-not $cmd) { continue }
    # The Store stub 'python' writes 'Python was not found' to stderr: that must not abort the search before 'py -3'.
    $exe = (Invoke-Native -DropErrors { & $cmd.Source @($cand | Select-Object -Skip 1) -c 'import sys; print(sys.executable)' } | Select-Object -Last 1)
    foreach ($try in @($exe, $cmd.Source)) {
        if (-not $try) { continue }
        Invoke-Native -DropErrors { & $try -c 'import os, sys; sys.exit(0 if os.path.exists(sys.argv[1]) else 3)' $pyScript } | Out-Null
        if ($LASTEXITCODE -eq 0) { $pythonExe = $try; break }
    }
    if ($pythonExe) { break }
}
if (-not $pythonExe) {
    Write-Host "Python not found (or it cannot read $PSScriptRoot). Install Python 3, then run this again." -ForegroundColor Red
    exit 1
}
$python = [pscustomobject]@{ Source = $pythonExe }
$base = Get-RouterBase $settings
# On a PC with less memory the router runs this recipe with a smaller context (auto-fit, or a ctx-size in
# config\overrides.json). Copilot must not send more than fits: prompt limit = that context minus the output reserve.
$maxPrompt = [int]$entry.copilot.maxPromptTokens
if (-not $Remove) {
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
        '--model', $entry.id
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
exit $LASTEXITCODE
