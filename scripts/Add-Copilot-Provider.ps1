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
$python = Get-Command python -ErrorAction SilentlyContinue
if (-not $python) { $python = Get-Command py -ErrorAction SilentlyContinue }
if (-not $python) {
    Write-Host "Python not found. Install Python 3, then run this again." -ForegroundColor Red
    exit 1
}
$base = Get-RouterBase $settings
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
        '--max-prompt', "$($entry.copilot.maxPromptTokens)",
        '--max-output', "$MaxOutput"
    )
    if ($entry.copilot.vision) { $pyArgs += '--vision' }
}
& $python.Source @pyArgs
exit $LASTEXITCODE
