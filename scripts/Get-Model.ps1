# Downloads one recipe's files (model, projector, draft) from Hugging Face into
# the models folder, with resume and SHA-256 checks. A file already on disk is
# kept only when its size and SHA-256 both match the catalog.
#   .\scripts\Get-Model.ps1 -List
#   .\scripts\Get-Model.ps1 -Recipe minicpm-v-4.7-fast
param(
    [string]$Recipe,
    [switch]$List,
    [int]$MinBytesPerSec = 8000000,
    [string]$DownloadBase = 'https://huggingface.co'
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\common.ps1"
$settings = Get-SurfaceUltraSettings
$catalog = Get-RecipeCatalog $settings

if ($List -or -not $Recipe) {
    $budget = $null
    if ($settings.AutoFit) { $budget = Get-GpuMemoryBudget $settings }
    if ($budget) { Write-Host ("This PC: {0} GB of GPU memory, up to {1} GB per model. 'Fits' is the context each recipe gets here." -f $budget.UsableGB, $budget.BudgetGB) }
    $overrides = Get-PresetOverrides $settings
    $catalog.recipes | ForEach-Object {
        $run = Get-RecipeRunContext $settings $_ $overrides $budget
        $fits = switch ($run.Status) {
            'full' { "yes, $([int]($run.Context / 1024))K" }
            'reduced' { "yes, $([int]($run.Context / 1024))K (smaller context)" }
            'override' { "$([int]($run.Context / 1024))K (overrides.json)" }
            'too-big' { 'no, too big' }
            default { '?' }
        }
        [pscustomobject]@{ Recipe = $_.id; Fits = $fits; MemoryGB = $_.memoryGB; Summary = $_.summary }
    } | Format-Table -AutoSize
    if (-not $Recipe) { Write-Host "Download one with: .\scripts\Get-Model.ps1 -Recipe <id>" }
    return
}

if (-not (Test-RecipeId $Recipe)) {
    Write-Host "Recipe id '$Recipe' is not a valid id. Use letters, digits, '.', '_' or '-'." -ForegroundColor Red
    exit 1
}
$entry = $catalog.recipes | Where-Object { $_.id -eq $Recipe }
if (-not $entry) {
    Write-Host "No recipe named '$Recipe'. Run .\scripts\Get-Model.ps1 -List to see the recipes." -ForegroundColor Red
    exit 1
}
$policy = Get-DownloadPolicy $DownloadBase
if (-not $policy) {
    Write-Host "Refusing download base '$DownloadBase'. Model files are downloaded over HTTPS from huggingface.co only." -ForegroundColor Red
    exit 1
}
if (-not (Get-Command curl.exe -ErrorAction SilentlyContinue)) {
    Write-Host "curl.exe not found. It ships with Windows 10 and later; check your PATH." -ForegroundColor Red
    exit 1
}
New-Item -ItemType Directory -Force $settings.ModelsDir | Out-Null

function Get-FileLengthLiteral([string]$Path) {
    $full = ConvertTo-ExtendedPath $Path
    if (-not (Test-Path -LiteralPath $full)) { return $null }
    return [int64](Get-Item -LiteralPath $full).Length
}

foreach ($file in $entry.files) {
    if (-not (Test-Sha256String ([string]$file.sha256))) {
        Write-Host "$($file.saveAs): refusing to download a file that has no SHA-256." -ForegroundColor Red
        exit 1
    }
    if (-not (Test-SaveAsName ([string]$file.saveAs))) {
        Write-Host "Refusing saveAs '$($file.saveAs)'. It must be a file name in the models folder, not a path." -ForegroundColor Red
        exit 1
    }
    $dst = Get-RecipeDownloadPath $settings $file
    if (-not $dst) {
        Write-Host "Refusing saveAs '$($file.saveAs)'. The file would not stay in the models folder." -ForegroundColor Red
        exit 1
    }
    $url = Get-ModelFileUrl $DownloadBase ([string]$file.repo) ([string]$file.path)
    if (-not $url) {
        Write-Host "$($file.saveAs): refusing the download URL. Repo and path must stay on https://huggingface.co." -ForegroundColor Red
        exit 1
    }
    $part = "$dst.part"
    $expectedSize = [int64]$file.size
    if ($expectedSize -lt 1) {
        Write-Host "$($file.saveAs): refusing a file with no size in the catalog." -ForegroundColor Red
        exit 1
    }
    $expectedHash = ([string]$file.sha256).ToLower()
    $dstLiteral = ConvertTo-ExtendedPath $dst
    $partLiteral = ConvertTo-ExtendedPath $part
    $parent = Split-Path -Parent $dst
    if ($parent) { New-Item -ItemType Directory -Force -Path (ConvertTo-ExtendedPath $parent) | Out-Null }
    $dstLen = Get-FileLengthLiteral $dst
    if ($null -ne $dstLen -and $dstLen -eq $expectedSize) {
        $got = (Get-FileHash -LiteralPath $dstLiteral -Algorithm SHA256).Hash.ToLower()
        if ($got -eq $expectedHash) {
            Write-Host "$($file.saveAs): already present"
            continue
        }
        Write-Host "$($file.saveAs): the file on disk does not match the catalog SHA-256, so it will be downloaded again."
        Remove-Item -LiteralPath $dstLiteral -Force -ErrorAction SilentlyContinue
    }
    for ($try = 1; $try -le 60; $try++) {
        $have = Get-FileLengthLiteral $part
        if ($null -eq $have) { $have = [int64]0 }
        if ($have -gt $expectedSize) {
            Write-Host "$($file.saveAs): partial file is larger than the catalog size, so it is discarded and the download starts again."
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $have = [int64]0
        }
        if ($have -eq $expectedSize) { break }
        Write-Host ("{0:HH:mm:ss} {1}: attempt {2}, have {3:N0} of {4:N0} MB" -f (Get-Date), $file.saveAs, $try, ($have / 1MB), ($expectedSize / 1MB))
        $download = Invoke-ResumableDownload $url $partLiteral $policy $MinBytesPerSec
        $curlExit = $download.ExitCode
        if ($curlExit -eq 0 -and -not (Test-RedirectTarget $download.EffectiveUrl $policy)) {
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            Write-Host "$($file.saveAs): refusing a redirect off https://huggingface.co (or onto another scheme)." -ForegroundColor Red
            exit 1
        }
        $after = Get-FileLengthLiteral $part
        if ($null -eq $after) { $after = [int64]0 }
        if ($curlExit -eq 0 -and $after -eq $expectedSize) { break }
        if ($after -gt $expectedSize) {
            Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            $after = [int64]0
        }
        if ($curlExit -ne 0) {
            # curl 22 is an HTTP error. A shorter partial is kept so a later run can resume.
            # An empty error body is removed. Either way, do not spin through all 60 tries.
            if ($curlExit -eq 22 -and $have -eq 0) {
                Remove-Item -LiteralPath $partLiteral -Force -ErrorAction SilentlyContinue
            }
            Write-Host "$($file.saveAs): download failed (curl exit $curlExit). Run this command again to resume a partial file." -ForegroundColor Red
            exit $curlExit
        }
    }
    $finalLen = Get-FileLengthLiteral $part
    if ($null -eq $finalLen -or $finalLen -ne $expectedSize) {
        Write-Host "$($file.saveAs): download incomplete (size does not match the catalog). Run this command again to resume." -ForegroundColor Red
        exit 1
    }
    $got = (Get-FileHash -LiteralPath $partLiteral -Algorithm SHA256).Hash.ToLower()
    if ($got -ne $expectedHash) {
        Write-Host "$($file.saveAs): SHA-256 mismatch. The partial file was kept and was not installed." -ForegroundColor Red
        exit 1
    }
    Write-Host "$($file.saveAs): SHA-256 verified"
    Move-Item -LiteralPath $partLiteral -Destination $dstLiteral -Force
    Write-Host "$($file.saveAs): ok"
}
Write-Host "Recipe $Recipe is ready. Start it with .\scripts\Start-Local-Models.ps1"
